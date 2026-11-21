/**
 * @typedef {Error & { data?: unknown, rpcCode?: number }} ProtocolError
 * @typedef {import("./app-server-protocol").AppServerMethod} AppServerMethod
 * @typedef {import("./app-server-protocol").AppServerNotification} AppServerNotification
 * @typedef {import("./app-server-protocol").AppServerNotificationHandler} AppServerNotificationHandler
 * @typedef {import("./app-server-protocol").ClientInfo} ClientInfo
 * @typedef {import("./app-server-protocol").AntigravityAppServerClientOptions} AntigravityAppServerClientOptions
 * @typedef {import("./app-server-protocol").InitializeCapabilities} InitializeCapabilities
 * @typedef {import("./app-server-protocol").Thread} Thread
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { parseBrokerEndpoint } from "./broker-endpoint.mjs";
import { ensureBrokerSession, loadBrokerSession } from "./broker-lifecycle.mjs";
import { collectReviewContext, resolveReviewTarget } from "./git.mjs";
import { terminateProcessTree } from "./process.mjs";
import { interpolateTemplate, loadPromptTemplate } from "./prompts.mjs";

const PLUGIN_ROOT_DIR = path.resolve(new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const READ_ONLY_SETTINGS_PATH = path.join(PLUGIN_ROOT_DIR, "schemas", "read-only-settings.json");
const PLUGIN_MANIFEST_URL = new URL("../../.claude-plugin/plugin.json", import.meta.url);
const PLUGIN_MANIFEST = JSON.parse(fs.readFileSync(PLUGIN_MANIFEST_URL, "utf8"));

export const BROKER_ENDPOINT_ENV = "ANTIGRAVITY_COMPANION_APP_SERVER_ENDPOINT";
export const BROKER_BUSY_RPC_CODE = -32001;

const THREAD_STORE_FILE = "companion_threads.json";
const LAST_CONVERSATIONS_FILE = path.join("cache", "last_conversations.json");
const IMPORT_LEDGER_FILE = "external_agent_session_imports.json";
const DEFAULT_TASK_TIMEOUT_MS = 30 * 60 * 1000;

export const TOOL_PATH_PARAM_KEYS = Object.freeze([
  "TargetFile",
  "AbsolutePath",
  "FilePath",
  "Path",
  "File",
  "absolute_path",
  "path",
  "file_path",
  "filepath"
]);

export function resolveTaskTimeoutMs(env = process.env) {
  const raw = env?.ANTIGRAVITY_TASK_TIMEOUT_MS;
  if (!raw) {
    return DEFAULT_TASK_TIMEOUT_MS;
  }
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_TASK_TIMEOUT_MS;
  }
  return parsed;
}

export function formatPrintTimeout(timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return null;
  }
  return `${Math.ceil(timeoutMs / 1000)}s`;
}

/** @type {ClientInfo} */
const DEFAULT_CLIENT_INFO = {
  title: "Antigravity Plugin",
  name: "Claude Code",
  version: PLUGIN_MANIFEST.version ?? "0.0.0"
};

/** @type {InitializeCapabilities} */
const DEFAULT_CAPABILITIES = {
  experimentalApi: false,
  requestAttestation: false,
  optOutNotificationMethods: []
};

function createProtocolError(message, data = undefined) {
  const error = /** @type {ProtocolError} */ (new Error(message));
  error.data = data;
  if (data && typeof data === "object" && "code" in data && data.code !== undefined) {
    error.rpcCode = /** @type {number} */ (data.code);
  }
  return error;
}

export function resolveAgyHome(env = process.env) {
  if (env?.AGY_HOME && String(env.AGY_HOME).trim()) {
    return path.resolve(String(env.AGY_HOME).trim());
  }
  const candidateHome = env?.HOME ? String(env.HOME).trim() : "";
  const isUsableHome =
    Boolean(candidateHome) &&
    (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(candidateHome) || candidateHome.startsWith("\\\\"));
  const homeDir = isUsableHome ? candidateHome : (env?.USERPROFILE ? String(env.USERPROFILE).trim() : "") || os.homedir();
  return path.join(homeDir, ".gemini", "antigravity-cli");
}

export function resolveAgyBinary(env = process.env) {
  if (process.platform !== "win32") {
    return { command: "agy", shell: false };
  }

  const rawPath = env?.PATH ?? env?.Path ?? process.env.PATH ?? "";
  const dirs = String(rawPath).split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of [".exe", ".cmd", ".bat"]) {
      const candidate = path.join(dir, `agy${ext}`);
      if (fs.existsSync(candidate)) {
        return ext === ".exe"
          ? { command: candidate, shell: false }
          : { command: "agy", shell: true };
      }
    }
  }
  return { command: "agy", shell: false };
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function readJsonOrNull(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function extractMessageText(content) {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === "string") {
          return block;
        }
        if (block && typeof block === "object" && typeof block.text === "string") {
          return block.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function normalizeText(value) {
  return typeof value === "string" ? value : "";
}

function mapAgyToolToThreadItem(stepUpdate, lifecycle) {
  const toolName = String(stepUpdate.tool_name || stepUpdate.tool_info?.name || "tool");
  const toolInfo = stepUpdate.tool_info && typeof stepUpdate.tool_info === "object" ? stepUpdate.tool_info : {};
  const params = toolInfo.parameters && typeof toolInfo.parameters === "object" ? toolInfo.parameters : {};
  const itemId = `tool_${stepUpdate.step_index ?? "0"}`;
  const failed = Boolean(toolInfo.error);
  const status = lifecycle === "started" ? "inProgress" : failed ? "failed" : "completed";

  if (stepUpdate.subagent_info && Array.isArray(stepUpdate.subagent_info.subagents)) {
    const receiverThreadIds = stepUpdate.subagent_info.subagents
      .map((sub) => sub?.conversation_id)
      .filter(Boolean);
    const agentsStates = {};
    for (const sub of stepUpdate.subagent_info.subagents) {
      if (sub?.conversation_id) {
        agentsStates[sub.conversation_id] = {
          status,
          message: sub.role || sub.type_name || "Subagent"
        };
      }
    }
    return {
      type: "collabAgentToolCall",
      id: itemId,
      tool: toolName,
      status,
      receiverThreadIds,
      agentsStates
    };
  }

  switch (toolName) {
    case "run_command":
      return {
        type: "commandExecution",
        id: itemId,
        command: String(params.CommandLine ?? params.command ?? params.cmd ?? "command"),
        status,
        exitCode: failed ? 1 : 0
      };
    case "write_to_file":
    case "write_file":
    case "replace_file_content":
    case "replace":
    case "edit_file":
    case "create_file":
    case "multi_replace_file_content":
    case "multi_replace":
    case "sed_file":
    case "notebook_edit": {
      let targetPath = "unknown";
      for (const key of TOOL_PATH_PARAM_KEYS) {
        if (typeof params[key] === "string" && params[key]) {
          targetPath = params[key];
          break;
        }
      }
      return {
        type: "fileChange",
        id: itemId,
        status,
        changes: [{ path: targetPath }]
      };
    }
    case "call_mcp_tool":
      return {
        type: "mcpToolCall",
        id: itemId,
        server: String(params.ServerName ?? "mcp"),
        tool: String(params.ToolName ?? toolName),
        status
      };
    case "search_web":
      return {
        type: "webSearch",
        id: itemId,
        query: String(params.query ?? ""),
        status
      };
    case "invoke_subagent":
    case "browser_subagent":
      return {
        type: "collabAgentToolCall",
        id: itemId,
        tool: toolName,
        status,
        receiverThreadIds: []
      };
    default:
      return {
        type: "dynamicToolCall",
        id: itemId,
        tool: toolName,
        status
      };
  }
}

class AppServerClientBase {
  constructor(cwd, options = {}) {
    this.cwd = cwd;
    this.options = options;
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = "";
    this.closed = false;
    this.exitError = null;
    /** @type {AppServerNotificationHandler | null} */
    this.notificationHandler = null;
    this.lineBuffer = "";
    this.transport = "unknown";

    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
  }

  setNotificationHandler(handler) {
    this.notificationHandler = handler;
  }

  /**
   * @template {AppServerMethod} M
   * @param {M} method
   * @param {import("./app-server-protocol").AppServerRequestParams<M>} params
   * @returns {Promise<import("./app-server-protocol").AppServerResponse<M>>}
   */
  request(method, params) {
    if (this.closed) {
      throw new Error("antigravity app-server client is closed.");
    }

    const id = this.nextId;
    this.nextId += 1;

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.sendMessage({ id, method, params });
    });
  }

  notify(method, params = {}) {
    if (this.closed) {
      return;
    }
    this.sendMessage({ method, params });
  }

  handleChunk(chunk) {
    this.lineBuffer += chunk;
    let newlineIndex = this.lineBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.lineBuffer.slice(0, newlineIndex);
      this.lineBuffer = this.lineBuffer.slice(newlineIndex + 1);
      this.handleLine(line);
      newlineIndex = this.lineBuffer.indexOf("\n");
    }
  }

  handleLine(line) {
    if (!line.trim()) {
      return;
    }

    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      this.handleExit(createProtocolError(`Failed to parse antigravity app-server JSONL: ${error.message}`, { line }));
      return;
    }

    if (message.id !== undefined && message.method) {
      this.handleServerRequest(message);
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);

      if (message.error) {
        pending.reject(
          createProtocolError(
            message.error.message ?? `antigravity app-server ${pending.method} failed.`,
            message.error
          )
        );
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }

    if (message.method && this.notificationHandler) {
      this.notificationHandler(/** @type {AppServerNotification} */ (message));
    }
  }

  handleServerRequest(message) {
    this.sendMessage({
      id: message.id,
      error: { code: -32601, message: `Unsupported server request: ${message.method}` }
    });
  }

  handleExit(error) {
    if (this.exitResolved) {
      return;
    }

    this.exitResolved = true;
    this.exitError = error ?? null;

    for (const pending of this.pending.values()) {
      pending.reject(this.exitError ?? new Error("antigravity app-server connection closed."));
    }
    this.pending.clear();
    this.resolveExit(undefined);
  }

  sendMessage(_message) {
    throw new Error("sendMessage must be implemented by subclasses.");
  }
}

/**
 * Direct in-process JSON-RPC adapter over the Antigravity CLI (`agy`).
 */
class DirectAntigravityAppServerClient {
  constructor(cwd, options = {}) {
    this.cwd = cwd;
    this.options = options;
    this.env = options.env ?? process.env;
    this.agyHome = resolveAgyHome(this.env);
    this.transport = "direct";
    this.stderr = "";
    this.closed = false;
    /** @type {AppServerNotificationHandler | null} */
    this.notificationHandler = null;
    this.threads = new Map();
    this.activeTurns = new Map();
    this.turnCounter = 0;
    this.threadCounter = 0;
    this.loadPersistedThreads();
  }

  setNotificationHandler(handler) {
    this.notificationHandler = handler;
  }

  emit(method, params) {
    this.notificationHandler?.({ method, params });
  }

  threadStorePath() {
    return path.join(this.agyHome, THREAD_STORE_FILE);
  }

  loadPersistedThreads() {
    try {
      const data = readJsonOrNull(this.threadStorePath());
      if (Array.isArray(data?.threads)) {
        for (const thread of data.threads) {
          if (thread?.id) {
            this.threads.set(thread.id, thread);
          }
        }
      }
    } catch {
      // Ignore corrupt thread cache on startup.
    }
  }

  savePersistedThreads() {
    const persisted = [...this.threads.values()].filter((thread) => !thread.ephemeral);
    writeJsonAtomic(this.threadStorePath(), { threads: persisted.slice(0, 200) });
  }

  updateLastConversationCache(cwd, conversationId) {
    if (!cwd || !conversationId) {
      return;
    }
    try {
      const cachePath = path.join(this.agyHome, LAST_CONVERSATIONS_FILE);
      const existing = readJsonOrNull(cachePath) ?? {};
      existing[path.resolve(cwd)] = conversationId;
      writeJsonAtomic(cachePath, existing);
    } catch {
      // Best-effort update to CLI conversation cache.
    }
  }

  readSettings() {
    const settingsPath = path.join(this.agyHome, "settings.json");
    if (!fs.existsSync(settingsPath)) {
      return {};
    }
    return JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  }

  async runAgyCheck(args, timeoutMs = 15000) {
    const binary = resolveAgyBinary(this.env);
    return new Promise((resolve) => {
      const proc = spawn(binary.command, args, {
        cwd: this.cwd,
        env: this.env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: binary.shell,
        windowsHide: true
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        if (proc.pid) {
          try {
            terminateProcessTree(proc.pid);
          } catch {
            // Ignore timeout cleanup failure.
          }
        }
        resolve({ status: 1, stdout, stderr: `${stderr}\nTimed out running agy ${args.join(" ")}`.trim() });
      }, timeoutMs);
      timer.unref?.();

      proc.stdout.setEncoding("utf8");
      proc.stderr.setEncoding("utf8");
      proc.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      proc.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      proc.on("error", (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ status: 1, stdout, stderr: error.message });
      });
      proc.on("close", (code) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ status: code ?? 0, stdout, stderr });
      });
    });
  }

  findThread(threadId) {
    if (this.threads.has(threadId)) {
      return this.threads.get(threadId);
    }
    for (const thread of this.threads.values()) {
      if (thread.agyConversationId === threadId) {
        return thread;
      }
    }
    return null;
  }

  registerOrUpdateThread(thread) {
    this.threads.set(thread.id, thread);
    if (!thread.ephemeral) {
      this.savePersistedThreads();
    }
    return thread;
  }

  async initialize() {
    // No external daemon needed for direct CLI calls.
  }

  async close() {
    this.closed = true;
    for (const active of this.activeTurns.values()) {
      active.interrupted = true;
      if (active.child?.pid) {
        try {
          terminateProcessTree(active.child.pid);
        } catch {
          // Ignore shutdown cleanup errors.
        }
      }
    }
    this.activeTurns.clear();
  }

  /**
   * @template {AppServerMethod} M
   * @param {M} method
   * @param {import("./app-server-protocol").AppServerRequestParams<M>} params
   * @returns {Promise<import("./app-server-protocol").AppServerResponse<M>>}
   */
  async request(method, params) {
    if (this.closed) {
      throw new Error("antigravity app-server client is closed.");
    }

    switch (method) {
      case "initialize":
        return /** @type {any} */ ({ userAgent: "antigravity-companion-direct" });

      case "account/read": {
        let settings = {};
        try {
          settings = this.readSettings();
        } catch {
          settings = {};
        }

        if (String(this.env?.AGY_ADC_AUTH ?? "").toLowerCase() === "true") {
          return /** @type {any} */ ({
            account: {
              type: "adc",
              project: this.env?.GOOGLE_CLOUD_QUOTA_PROJECT || settings.gcp?.project || null
            },
            requiresGoogleAuth: true
          });
        }

        const provider = typeof settings.modelProvider === "string" ? settings.modelProvider.trim() : "";
        if (provider === "gemini") {
          const apiKey = typeof this.env?.GEMINI_API_KEY === "string" ? this.env.GEMINI_API_KEY.trim() : "";
          return /** @type {any} */ ({
            account: apiKey ? { type: "apiKey" } : null,
            requiresGoogleAuth: true
          });
        }

        if (provider && provider !== "google") {
          return /** @type {any} */ ({
            account: null,
            requiresGoogleAuth: false
          });
        }

        if (settings.auth?.type === "apiKey" || settings.auth?.type === "gemini-api-key") {
          return /** @type {any} */ ({
            account: { type: "apiKey" },
            requiresGoogleAuth: true
          });
        }

        const modelsCheck = await this.runAgyCheck(["models"]);
        if (modelsCheck.status !== 0) {
          return /** @type {any} */ ({
            account: null,
            requiresGoogleAuth: true
          });
        }

        return /** @type {any} */ ({
          account: {
            type: "google",
            email: typeof settings.accountEmail === "string" ? settings.accountEmail : null
          },
          requiresGoogleAuth: true
        });
      }

      case "config/read": {
        const config = this.readSettings();
        if (config?.configError) {
          throw createProtocolError(String(config.configError));
        }
        return /** @type {any} */ ({
          config,
          origins: {}
        });
      }

      case "thread/start": {
        const p = /** @type {import("./app-server-protocol").ThreadStartParams} */ (params);
        this.threadCounter += 1;
        const threadId = `thr_${Date.now().toString(36)}_${this.threadCounter}`;
        const ts = nowSeconds();
        /** @type {Thread} */
        const thread = {
          id: threadId,
          agyConversationId: null,
          preview: "",
          ephemeral: Boolean(p.ephemeral ?? true),
          modelProvider: "google",
          createdAt: ts,
          updatedAt: ts,
          status: { type: "idle" },
          path: null,
          cwd: p.cwd || this.cwd,
          cliVersion: "agy",
          source: "appServer",
          agentNickname: null,
          agentRole: null,
          gitInfo: null,
          name: null,
          turns: [],
          // @ts-ignore internal metadata
          sandbox: p.sandbox ?? "read-only"
        };
        this.registerOrUpdateThread(thread);
        this.emit("thread/started", { thread: { id: thread.id } });
        return /** @type {any} */ ({
          thread,
          model: p.model ?? null,
          modelProvider: "google",
          cwd: thread.cwd,
          approvalPolicy: p.approvalPolicy ?? "never",
          sandbox: { type: p.sandbox ?? "read-only" }
        });
      }

      case "thread/resume": {
        const p = /** @type {import("./app-server-protocol").ThreadResumeParams} */ (params);
        let thread = this.findThread(p.threadId);
        if (!thread) {
          const ts = nowSeconds();
          thread = {
            id: p.threadId,
            agyConversationId: p.threadId,
            preview: "",
            ephemeral: false,
            modelProvider: "google",
            createdAt: ts,
            updatedAt: ts,
            status: { type: "idle" },
            cwd: p.cwd || this.cwd,
            source: "appServer",
            name: null,
            // @ts-ignore internal metadata
            sandbox: p.sandbox ?? "read-only"
          };
        } else {
          thread.updatedAt = nowSeconds();
          // @ts-ignore internal metadata
          if (p.sandbox) {
            // @ts-ignore internal metadata
            thread.sandbox = p.sandbox;
          }
        }
        this.registerOrUpdateThread(thread);
        return /** @type {any} */ ({
          thread,
          model: p.model ?? null,
          modelProvider: "google",
          cwd: thread.cwd,
          approvalPolicy: p.approvalPolicy ?? "never",
          sandbox: { type: p.sandbox ?? "read-only" }
        });
      }

      case "thread/name/set": {
        const p = /** @type {import("./app-server-protocol").ThreadSetNameParams} */ (params);
        const thread = this.findThread(p.threadId);
        if (!thread) {
          throw createProtocolError(`unknown thread ${p.threadId}`);
        }
        thread.name = p.name;
        thread.updatedAt = nowSeconds();
        this.registerOrUpdateThread(thread);
        this.emit("thread/name/updated", { threadId: thread.id, threadName: p.name });
        return /** @type {any} */ ({});
      }

      case "thread/list": {
        const p = /** @type {import("./app-server-protocol").ThreadListParams} */ (params ?? {});
        this.loadPersistedThreads();
        let data = [...this.threads.values()].filter((thread) => !thread.ephemeral);
        if (p.cwd) {
          const targetCwd = path.resolve(p.cwd);
          data = data.filter((thread) => thread.cwd && path.resolve(thread.cwd) === targetCwd);
        }
        if (p.searchTerm) {
          data = data.filter((thread) => String(thread.name ?? "").includes(p.searchTerm));
        }
        data.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
        if (p.limit && p.limit > 0) {
          data = data.slice(0, p.limit);
        }
        return /** @type {any} */ ({ data, nextCursor: null });
      }

      case "review/start": {
        const p = /** @type {import("./app-server-protocol").ReviewStartParams} */ (params);
        const sourceThread = this.findThread(p.threadId);
        if (!sourceThread) {
          throw createProtocolError(`unknown thread ${p.threadId}`);
        }

        let reviewThread = sourceThread;
        if (p.delivery === "detached") {
          this.threadCounter += 1;
          const detachedId = `thr_${Date.now().toString(36)}_${this.threadCounter}`;
          const ts = nowSeconds();
          reviewThread = {
            id: detachedId,
            agyConversationId: null,
            ephemeral: true,
            cwd: sourceThread.cwd,
            createdAt: ts,
            updatedAt: ts,
            source: "appServer",
            // @ts-ignore internal metadata
            sandbox: "read-only"
          };
          this.registerOrUpdateThread(reviewThread);
          this.emit("thread/started", { thread: { id: reviewThread.id } });
        }

        const targetCwd = reviewThread.cwd || this.cwd;
        const target =
          p.target?.type === "baseBranch"
            ? resolveReviewTarget(targetCwd, { base: p.target.branch })
            : resolveReviewTarget(targetCwd, { scope: "working-tree" });
        const context = collectReviewContext(targetCwd, target);
        const template = loadPromptTemplate(PLUGIN_ROOT_DIR, "review");
        const prompt = interpolateTemplate(template, {
          TARGET_LABEL: target.label,
          REVIEW_COLLECTION_GUIDANCE: context.collectionGuidance,
          REVIEW_INPUT: context.content
        });

        const turnId = this.launchAgyTurn(reviewThread, {
          prompt,
          model: p.model ?? null,
          effort: null,
          sandbox: "read-only",
          outputSchema: null,
          reviewModeLabel: target.label
        });

        return /** @type {any} */ ({
          turn: { id: turnId, status: "inProgress", items: [], error: null },
          reviewThreadId: reviewThread.id
        });
      }

      case "turn/start": {
        const p = /** @type {import("./app-server-protocol").TurnStartParams} */ (params);
        const thread = this.findThread(p.threadId);
        if (!thread) {
          throw createProtocolError(`unknown thread ${p.threadId}`);
        }
        const prompt = (p.input ?? [])
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join("\n");
        const turnId = this.launchAgyTurn(thread, {
          prompt,
          model: p.model ?? null,
          effort: p.effort ?? null,
          // @ts-ignore internal metadata
          sandbox: thread.sandbox ?? "read-only",
          outputSchema: p.outputSchema ?? null,
          reviewModeLabel: null
        });

        return /** @type {any} */ ({
          turn: { id: turnId, status: "inProgress", items: [], error: null }
        });
      }

      case "turn/interrupt": {
        const p = /** @type {import("./app-server-protocol").TurnInterruptParams} */ (params);
        const active = this.findActiveTurn(p.turnId, p.threadId);
        if (active) {
          active.interrupted = true;
          if (active.child?.pid) {
            try {
              terminateProcessTree(active.child.pid);
            } catch {
              // Ignore already-exited subprocesses.
            }
          }
          if (!active.completed) {
            active.completed = true;
            this.activeTurns.delete(active.turnId);
            this.emit("turn/completed", {
              threadId: active.threadId,
              turn: { id: active.turnId, status: "interrupted", items: [], error: null }
            });
          }
        }
        return /** @type {any} */ ({});
      }

      case "externalAgentConfig/import": {
        const p = /** @type {import("./app-server-protocol").ExternalAgentConfigImportParams} */ (params);
        const sessions = (p.migrationItems ?? []).flatMap((item) =>
          item.details && Array.isArray(item.details.sessions) ? item.details.sessions : []
        );
        const session = sessions[0];
        if (!session?.path) {
          throw createProtocolError("Missing Claude session migration entry.");
        }

        const canonicalSource = fs.realpathSync(session.path);
        const contents = fs.readFileSync(canonicalSource, "utf8");
        const contentSha256 = crypto.createHash("sha256").update(contents).digest("hex");
        const ledgerPath = path.join(this.agyHome, IMPORT_LEDGER_FILE);
        const ledger = readJsonOrNull(ledgerPath) ?? { records: [] };
        const records = Array.isArray(ledger.records) ? ledger.records : [];
        const existingRecord = records
          .filter(
            (record) =>
              record?.source_path === canonicalSource &&
              record?.content_sha256 === contentSha256 &&
              typeof record?.imported_thread_id === "string"
          )
          .at(-1);

        if (existingRecord) {
          this.emit("externalAgentConfig/import/completed", {});
          return /** @type {any} */ ({});
        }

        const lines = contents
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean);

        const titleEntry = lines.find((entry) => entry.type === "custom-title" && entry.customTitle);
        const title = titleEntry?.customTitle ?? `Imported Claude session ${path.basename(canonicalSource, ".jsonl")}`;
        const transcriptMessages = lines
          .filter((entry) => entry.type === "user" || entry.type === "assistant")
          .map((entry) => {
            const text = extractMessageText(entry.message?.content ?? entry.content ?? "");
            return text ? `${entry.type.toUpperCase()}: ${text}` : "";
          })
          .filter(Boolean);

        const importPrompt = [
          "<task>",
          "This conversation is being transferred from a Claude Code session so the user can continue working in Antigravity.",
          `Session title: ${title}`,
          "Read and retain the transferred history below, then acknowledge the transfer and summarize the current state concisely in 1-3 sentences so the user can continue.",
          "</task>",
          "",
          "<transferred_claude_session>",
          transcriptMessages.join("\n\n"),
          "</transferred_claude_session>"
        ].join("\n");

        const result = await this.runTransferTurn(session.cwd || this.cwd, importPrompt);
        if (!result.conversationId) {
          throw createProtocolError(
            result.error || "Antigravity did not return a conversation ID for the imported Claude session."
          );
        }

        const ts = nowSeconds();
        this.registerOrUpdateThread({
          id: result.conversationId,
          agyConversationId: result.conversationId,
          preview: transcriptMessages[0] ?? "",
          ephemeral: false,
          modelProvider: "google",
          createdAt: ts,
          updatedAt: ts,
          status: { type: "idle" },
          cwd: session.cwd || this.cwd,
          source: "appServer",
          name: title
        });

        records.push({
          source_path: canonicalSource,
          content_sha256: contentSha256,
          imported_thread_id: result.conversationId,
          imported_at: ts,
          source_modified_at: null
        });
        writeJsonAtomic(ledgerPath, { records });
        this.updateLastConversationCache(session.cwd || this.cwd, result.conversationId);
        this.emit("externalAgentConfig/import/completed", {});
        return /** @type {any} */ ({});
      }

      default:
        throw createProtocolError(`Unsupported method: ${method}`, { code: -32601 });
    }
  }

  findActiveTurn(turnId, threadId) {
    if (turnId && this.activeTurns.has(turnId)) {
      return this.activeTurns.get(turnId);
    }
    if (threadId) {
      for (const active of this.activeTurns.values()) {
        if (active.threadId === threadId || active.agyConversationId === threadId) {
          return active;
        }
      }
    }
    return null;
  }

  async runTransferTurn(cwd, prompt) {
    const binary = resolveAgyBinary(this.env);
    const args = [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--add-dir",
      cwd
    ];
    const printTimeout = formatPrintTimeout(resolveTaskTimeoutMs(this.env));
    if (printTimeout) {
      args.push("--print-timeout", printTimeout);
    }
    return new Promise((resolve) => {
      const child = spawn(binary.command, args, {
        cwd,
        env: this.env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: binary.shell,
        windowsHide: true
      });
      child.stdin.on("error", () => {});
      let conversationId = null;
      let errorMsg = "";
      let stderr = "";
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        if (!line.trim()) {
          return;
        }
        try {
          const event = JSON.parse(line);
          if (event.conversation_id) {
            conversationId = event.conversation_id;
          }
          if (event.event === "result" && event.result) {
            if (event.result.conversation_id) {
              conversationId = event.result.conversation_id;
            }
            if (event.result.status !== "SUCCESS" && event.result.error) {
              errorMsg = event.result.error;
            }
          }
        } catch {
          // Ignore malformed line in transfer stream.
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", (err) => {
        resolve({ conversationId: null, error: err.message });
      });
      child.on("close", (code) => {
        rl.close();
        if (code !== 0 && !conversationId) {
          resolve({ conversationId: null, error: errorMsg || stderr.trim() || `agy exited with code ${code}` });
          return;
        }
        resolve({ conversationId, error: errorMsg || null });
      });
      child.stdin.write(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`);
      child.stdin.end();
    });
  }

  launchAgyTurn(thread, { prompt, model, effort, sandbox, outputSchema, reviewModeLabel }) {
    this.turnCounter += 1;
    const turnId = `turn_${Date.now().toString(36)}_${this.turnCounter}`;
    const threadId = thread.id;
    const cwd = thread.cwd || this.cwd;

    let schemaFilePath = null;
    if (outputSchema && typeof outputSchema === "object") {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-schema-"));
      schemaFilePath = path.join(tmpDir, "schema.json");
      fs.writeFileSync(schemaFilePath, JSON.stringify(outputSchema), "utf8");
    }

    const args = [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--add-dir",
      cwd
    ];
    if (thread.agyConversationId) {
      args.push("--conversation", thread.agyConversationId);
    }
    if (model) {
      args.push("--model", String(model));
    }
    if (effort) {
      const rawEffort = String(effort).toLowerCase();
      const mappedEffort = rawEffort === "none" || rawEffort === "minimal" ? "low" : rawEffort;
      args.push("--effort", mappedEffort);
    }
    if (sandbox === "workspace-write") {
      args.push("--dangerously-skip-permissions");
    } else {
      // Ephemeral session-only settings allow read-only git inspection without
      // bypassing write permissions or activating Windows terminal sandboxing.
      args.push("--settings", READ_ONLY_SETTINGS_PATH);
    }
    if (schemaFilePath) {
      args.push("--json-schema", schemaFilePath);
    }
    const printTimeout = formatPrintTimeout(resolveTaskTimeoutMs(this.env));
    if (printTimeout) {
      args.push("--print-timeout", printTimeout);
    }

    const binary = resolveAgyBinary(this.env);
    const child = spawn(binary.command, args, {
      cwd,
      env: this.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: binary.shell,
      windowsHide: true
    });
    child.stdin.on("error", () => {});

    const turnCtx = {
      turnId,
      threadId,
      agyConversationId: thread.agyConversationId ?? null,
      child,
      interrupted: false,
      completed: false,
      startedEmitted: false,
      responseText: "",
      localStderr: "",
      notices: [],
      toolErrors: [],
      seenSubagents: new Set()
    };
    this.activeTurns.set(turnId, turnCtx);

    const cleanupSchema = () => {
      if (!schemaFilePath) {
        return;
      }
      try {
        fs.rmSync(path.dirname(schemaFilePath), { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of temp schema file.
      }
      schemaFilePath = null;
    };

    const ensureTurnStarted = () => {
      if (turnCtx.startedEmitted) {
        return;
      }
      turnCtx.startedEmitted = true;
      this.emit("turn/started", {
        threadId,
        turn: { id: turnId, status: "inProgress", items: [], error: null },
        conversationId: turnCtx.agyConversationId
      });
      if (reviewModeLabel) {
        this.emit("item/started", {
          threadId,
          turnId,
          item: { type: "enteredReviewMode", id: turnId, review: reviewModeLabel }
        });
      }
    };

    const finalizeTurn = (status, finalText = "", errorObj = null) => {
      if (turnCtx.completed) {
        return;
      }
      turnCtx.completed = true;
      this.activeTurns.delete(turnId);
      cleanupSchema();
      ensureTurnStarted();

      if (!thread.ephemeral && turnCtx.agyConversationId) {
        this.updateLastConversationCache(cwd, turnCtx.agyConversationId);
      }

      if (status === "completed") {
        if (reviewModeLabel) {
          this.emit("item/completed", {
            threadId,
            turnId,
            item: { type: "exitedReviewMode", id: turnId, review: finalText }
          });
        } else if (finalText) {
          this.emit("item/completed", {
            threadId,
            turnId,
            item: { type: "agentMessage", id: `msg_${turnId}`, text: finalText, phase: "final_answer" }
          });
        }
      } else if (errorObj) {
        this.emit("error", { threadId, turnId, error: errorObj });
      }

      this.emit("turn/completed", {
        threadId,
        turn: { id: turnId, status, items: [], error: errorObj },
        conversationId: turnCtx.agyConversationId
      });
    };

    const handleAgyEvent = (event) => {
      if (!event || typeof event !== "object") {
        return;
      }

      if (event.event === "init") {
        if (event.conversation_id) {
          turnCtx.agyConversationId = event.conversation_id;
          thread.agyConversationId = event.conversation_id;
          thread.updatedAt = nowSeconds();
          this.registerOrUpdateThread(thread);
        }
        ensureTurnStarted();
        return;
      }

      if (event.event === "step_update" && event.step_update) {
        ensureTurnStarted();
        const su = event.step_update;
        const stepType = su.step_type;
        const state = su.state === "ACTIVE" ? "started" : "completed";

        if (su.subagent_info && Array.isArray(su.subagent_info.subagents)) {
          for (const sub of su.subagent_info.subagents) {
            if (sub?.conversation_id && !turnCtx.seenSubagents.has(sub.conversation_id)) {
              turnCtx.seenSubagents.add(sub.conversation_id);
              this.emit("thread/started", {
                thread: {
                  id: sub.conversation_id,
                  name: sub.role || sub.type_name || sub.conversation_id,
                  agentNickname: sub.role || sub.type_name || null,
                  agentRole: sub.type_name || null
                }
              });
            }
          }
        }

        if (stepType === "thinking" || stepType === "thought" || stepType === "reasoning") {
          const text = normalizeText(su.text_delta) || normalizeText(su.thinking) || normalizeText(su.summary);
          if (state === "completed" && text.trim()) {
            this.emit("item/completed", {
              threadId,
              turnId,
              item: {
                type: "reasoning",
                id: `reasoning_${su.step_index ?? "0"}`,
                summary: [{ text }],
                content: []
              }
            });
          }
          return;
        }

        if (stepType === "tool") {
          const toolInfo = su.tool_info && typeof su.tool_info === "object" ? su.tool_info : {};
          if (toolInfo.error) {
            turnCtx.toolErrors.push({
              tool: String(su.tool_name || toolInfo.name || "tool"),
              type: toolInfo.error.type ?? null,
              message: String(toolInfo.error.message ?? toolInfo.error)
            });
          }
          const item = mapAgyToolToThreadItem(su, state);
          this.emit(state === "started" ? "item/started" : "item/completed", {
            threadId,
            turnId,
            item
          });
          return;
        }

        if (stepType === "agent_response") {
          if (typeof su.text_delta === "string") {
            turnCtx.responseText += su.text_delta;
          }
          return;
        }

        return;
      }

      const resultPayload = event.event === "result" ? event.result : typeof event.status === "string" ? event : null;
      if (resultPayload) {
        if (resultPayload.conversation_id) {
          turnCtx.agyConversationId = resultPayload.conversation_id;
          thread.agyConversationId = resultPayload.conversation_id;
          thread.updatedAt = nowSeconds();
          this.registerOrUpdateThread(thread);
        }

        if (resultPayload.status === "SUCCESS") {
          let finalText = "";
          if (outputSchema && resultPayload.structured_output !== undefined) {
            finalText = JSON.stringify(resultPayload.structured_output);
          } else if (typeof resultPayload.response === "string" && resultPayload.response.length > 0) {
            finalText = resultPayload.response;
          } else {
            finalText = turnCtx.responseText;
          }
          if (!finalText.trim() && resultPayload.structured_output === undefined) {
            const denied = turnCtx.toolErrors.filter((entry) => /permission/i.test(entry.message));
            const noticeText = turnCtx.notices.join(" ").trim();
            if (denied.length > 0 || noticeText) {
              const detail =
                noticeText ||
                denied
                  .map((entry) => `${entry.tool}: ${entry.message.replace(/\s+/g, " ").trim()}`)
                  .join(" | ");
              finalizeTurn("failed", "", {
                message: `Antigravity produced no output. ${detail}`
              });
              return;
            }
          }
          finalizeTurn("completed", finalText, null);
        } else {
          const isInterrupted = resultPayload.status === "INTERRUPTED" || resultPayload.status === "CANCELED";
          const errMessage =
            resultPayload.error ||
            turnCtx.notices.join(" ").trim() ||
            turnCtx.localStderr.trim() ||
            `Antigravity turn ended with status ${resultPayload.status || "ERROR"}.`;
          finalizeTurn(isInterrupted ? "interrupted" : "failed", "", { message: errMessage });
        }
      }
    };

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (!line.trim()) {
        return;
      }
      try {
        handleAgyEvent(JSON.parse(line));
      } catch {
        const notice = line.trim();
        if (notice) {
          turnCtx.notices.push(notice);
        }
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      turnCtx.localStderr += chunk;
      this.stderr += chunk;
    });

    child.on("error", (error) => {
      rl.close();
      finalizeTurn("failed", "", { message: error.message });
    });

    child.on("close", (code) => {
      rl.close();
      if (turnCtx.completed) {
        return;
      }
      if (turnCtx.interrupted) {
        finalizeTurn("interrupted", "", null);
        return;
      }
      if (code === 0 && turnCtx.responseText) {
        finalizeTurn("completed", turnCtx.responseText, null);
        return;
      }
      const errMessage =
        turnCtx.localStderr.trim() ||
        `agy exited unexpectedly (${code === null ? "signal" : `exit ${code}`}).`;
      finalizeTurn("failed", "", { message: errMessage });
    });

    child.stdin.write(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`);
    child.stdin.end();
    return turnId;
  }
}

class BrokerAntigravityAppServerClient extends AppServerClientBase {
  constructor(cwd, options = {}) {
    super(cwd, options);
    this.transport = "broker";
    this.endpoint = options.brokerEndpoint;
  }

  async initialize() {
    await new Promise((resolve, reject) => {
      const target = parseBrokerEndpoint(this.endpoint);
      this.socket = net.createConnection({ path: target.path });
      this.socket.setEncoding("utf8");
      this.socket.on("connect", resolve);
      this.socket.on("data", (chunk) => {
        this.handleChunk(chunk);
      });
      this.socket.on("error", (error) => {
        if (!this.exitResolved) {
          reject(error);
        }
        this.handleExit(error);
      });
      this.socket.on("close", () => {
        this.handleExit(this.exitError);
      });
    });

    await this.request("initialize", {
      clientInfo: this.options.clientInfo ?? DEFAULT_CLIENT_INFO,
      capabilities: this.options.capabilities ?? DEFAULT_CAPABILITIES
    });
    this.notify("initialized", {});
  }

  async close() {
    if (this.closed) {
      await this.exitPromise;
      return;
    }

    this.closed = true;
    if (this.socket) {
      this.socket.end();
    }
    await this.exitPromise;
  }

  sendMessage(message) {
    const line = `${JSON.stringify(message)}\n`;
    const socket = this.socket;
    if (!socket) {
      throw new Error("antigravity app-server broker connection is not connected.");
    }
    socket.write(line);
  }
}

export class AntigravityAppServerClient {
  static async connect(cwd, options = {}) {
    let brokerEndpoint = null;
    if (!options.disableBroker) {
      brokerEndpoint =
        options.brokerEndpoint ?? options.env?.[BROKER_ENDPOINT_ENV] ?? process.env[BROKER_ENDPOINT_ENV] ?? null;
      if (!brokerEndpoint && options.reuseExistingBroker) {
        brokerEndpoint = loadBrokerSession(cwd)?.endpoint ?? null;
      }
      if (!brokerEndpoint && !options.reuseExistingBroker) {
        const brokerSession = await ensureBrokerSession(cwd, { env: options.env });
        brokerEndpoint = brokerSession?.endpoint ?? null;
      }
    }
    const client = brokerEndpoint
      ? new BrokerAntigravityAppServerClient(cwd, { ...options, brokerEndpoint })
      : new DirectAntigravityAppServerClient(cwd, options);
    await client.initialize();
    return client;
  }
}
