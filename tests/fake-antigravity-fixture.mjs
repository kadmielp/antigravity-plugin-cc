import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { writeExecutable } from "./helpers.mjs";

export function writeFakeAgySettings(homeDir, settings) {
  const agyDir = path.join(homeDir, ".gemini", "antigravity-cli");
  fs.mkdirSync(agyDir, { recursive: true });
  fs.writeFileSync(path.join(agyDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

export function writeRawFakeAgySettings(homeDir, rawText) {
  const agyDir = path.join(homeDir, ".gemini", "antigravity-cli");
  fs.mkdirSync(agyDir, { recursive: true });
  fs.writeFileSync(path.join(agyDir, "settings.json"), rawText, "utf8");
}

export function installFakeAntigravity(binDir, behavior = "review-ok") {
  const statePath = path.join(binDir, "fake-antigravity-state.json");
  const scriptPath = path.join(binDir, "agy");
  const source = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const STATE_PATH = ${JSON.stringify(statePath)};
const BEHAVIOR = ${JSON.stringify(behavior)};

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { nextConversationId: 1, invocations: 0, runs: [], lastTurnStart: null };
  }
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return null;
}

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("1.3.3");
  process.exit(0);
}
if (args[0] === "--help") {
  console.log("Usage of agy.exe:\\n  --input-format\\n  --output-format\\n  --conversation\\n  --json-schema\\n  --dangerously-skip-permissions\\n  --sandbox");
  process.exit(0);
}
if (args[0] === "models") {
  if (BEHAVIOR === "logged-out" || BEHAVIOR === "refreshable-auth" || BEHAVIOR === "auth-run-fails") {
    console.error("authentication required: run agy to sign in");
    process.exit(1);
  }
  console.log("gemini-4-neon-high\\tGemini 4 Neon (High)");
  console.log("gemini-3.8-flash-high\\tGemini 3.8 Flash (High)");
  process.exit(0);
}

const isStream = args.includes("--input-format") && args.includes("stream-json");
if (!isStream) {
  process.exit(1);
}

const conversationArg = parseFlag(args, "--conversation");
const modelArg = parseFlag(args, "--model");
const effortArg = parseFlag(args, "--effort");
const schemaPath = parseFlag(args, "--json-schema");
const addDirArg = parseFlag(args, "--add-dir");
const settingsArg = parseFlag(args, "--settings");
const printTimeoutArg = parseFlag(args, "--print-timeout");
const dangerouslySkipPermissions = args.includes("--dangerously-skip-permissions");
const sandboxFlag = args.includes("--sandbox");

function structuredReviewPayload(prompt) {
  if (prompt.includes("adversarial software review")) {
    if (BEHAVIOR === "adversarial-clean") {
      return {
        verdict: "approve",
        summary: "No material issues found.",
        findings: [],
        next_steps: []
      };
    }
    return {
      verdict: "needs-attention",
      summary: "One adversarial concern surfaced.",
      findings: [
        {
          severity: "high",
          title: "Missing empty-state guard",
          body: "The change assumes data is always present.",
          file: "src/app.js",
          line_start: 4,
          line_end: 6,
          confidence: 0.87,
          recommendation: "Handle empty collections before indexing."
        }
      ],
      next_steps: ["Add an empty-state test."]
    };
  }
  return {
    verdict: "approve",
    summary: "No material issues found.",
    findings: [],
    next_steps: []
  };
}

function buildResponseText(prompt) {
  if (prompt.includes("<transferred_claude_session>")) {
    return "Transferred Claude session context received and ready to continue.";
  }
  if (prompt.includes("<task>") && prompt.includes("Only review the work from the previous Claude turn.")) {
    if (BEHAVIOR === "adversarial-clean") {
      return "ALLOW: No blocking issues found in the previous turn.";
    }
    return "BLOCK: Missing empty-state guard in src/app.js:4-6.";
  }
  if (prompt.includes("You are Antigravity performing a focused, read-only code review")) {
    if (prompt.includes("Target: branch diff against")) {
      const m = prompt.match(/Target: branch diff against ([^\\r\\n]+)/);
      const branch = m ? m[1].trim() : "main";
      return "Reviewed changes against " + branch + ".\\nNo material issues found.";
    }
    return "Reviewed uncommitted changes.\\nNo material issues found.";
  }
  if (conversationArg || prompt.includes("Continue from the current thread state") || prompt.includes("follow up")) {
    return "Resumed the prior run.\\nFollow-up prompt accepted.";
  }
  return "Handled the requested task.\\nTask prompt accepted.";
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) {
    return;
  }
  const msg = JSON.parse(line);
  if (msg.event !== "user") {
    return;
  }
  const content = typeof msg.message?.content === "string"
    ? msg.message.content
    : Array.isArray(msg.message?.content)
      ? msg.message.content.map((b) => b.text || "").join("\\n")
      : "";

  const state = loadState();
  state.invocations = (state.invocations || 0) + 1;

  if (BEHAVIOR === "auth-run-fails") {
    saveState(state);
    send({
      event: "result",
      result: {
        conversation_id: "",
        status: "ERROR",
        response: "",
        error: "authentication expired; run agy to sign in"
      }
    });
    process.exit(1);
  }

  const conversationId = conversationArg || ("conv_" + state.nextConversationId++);
  const runRecord = {
    conversationId,
    resumedFrom: conversationArg,
    model: modelArg,
    effort: effortArg,
    addDir: addDirArg,
    settings: settingsArg,
    printTimeout: printTimeoutArg,
    dangerouslySkipPermissions,
    sandbox: sandboxFlag,
    hasSchema: Boolean(schemaPath),
    prompt: content
  };
  state.runs.push(runRecord);
  state.lastTurnStart = runRecord;
  saveState(state);

  send({
    event: "init",
    conversation_id: conversationId,
    init: {
      cwd: process.cwd(),
      tools: ["run_command", "write_to_file", "view_file"],
      permission_mode: dangerouslySkipPermissions ? "always-proceed" : "request-review",
      ...(modelArg ? { model: modelArg } : {})
    }
  });
  send({
    event: "step_update",
    step_update: {
      conversation_id: conversationId,
      step_index: 0,
      state: "DONE",
      step_type: "user_input"
    }
  });

  const emitCompletion = () => {
    if (BEHAVIOR === "permission-denied") {
      send({
        event: "step_update",
        step_update: {
          conversation_id: conversationId,
          step_index: 1,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "pwd" }
          }
        }
      });
      send({
        event: "step_update",
        step_update: {
          conversation_id: conversationId,
          step_index: 1,
          state: "ERROR",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "pwd" },
            error: {
              type: "TOOL_ERROR",
              message: "permission check failed for command \\"pwd\\": user denied permission"
            }
          }
        }
      });
      process.stdout.write(
        "jetski: no output produced — a tool required the \\"command\\" permission that headless mode cannot prompt for, so it was auto-denied.\\n"
      );
      send({
        event: "result",
        result: {
          conversation_id: conversationId,
          status: "SUCCESS",
          response: "",
          duration_seconds: 0.1,
          num_turns: 1
        }
      });
      process.exit(0);
    }
    if (BEHAVIOR === "with-reasoning") {
      send({
        event: "step_update",
        step_update: {
          conversation_id: conversationId,
          step_index: 1,
          state: "DONE",
          step_type: "thinking",
          thinking: "Inspected the prompt, gathered evidence, and checked the highest-risk paths first."
        }
      });
    }

    if (BEHAVIOR === "with-subagent") {
      send({
        event: "step_update",
        step_update: {
          conversation_id: conversationId,
          step_index: 1,
          state: "DONE",
          step_type: "tool",
          tool_name: "invoke_subagent",
          subagent_info: {
            subagents: [
              {
                type_name: "research",
                role: "design-challenger",
                conversation_id: "sub_conv_1"
              }
            ]
          },
          tool_info: {
            name: "invoke_subagent",
            parameters: { Role: "design-challenger" },
            output: "Completed subagent review"
          }
        }
      });
    }

    if (schemaPath) {
      if (BEHAVIOR === "invalid-json") {
        send({
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            step_index: 2,
            state: "DONE",
            step_type: "agent_response",
            text_delta: "not valid json"
          }
        });
        send({
          event: "result",
          result: {
            conversation_id: conversationId,
            status: "SUCCESS",
            response: "not valid json",
            duration_seconds: 0.1,
            num_turns: 1
          }
        });
        process.exit(0);
      }

      const structured = structuredReviewPayload(content);
      const serialized = JSON.stringify(structured);
      send({
        event: "step_update",
        step_update: {
          conversation_id: conversationId,
          step_index: 2,
          state: "DONE",
          step_type: "agent_response",
          text_delta: serialized
        }
      });
      send({
        event: "result",
        result: {
          conversation_id: conversationId,
          status: "SUCCESS",
          response: serialized,
          structured_output: structured,
          duration_seconds: 0.1,
          num_turns: 1
        }
      });
      process.exit(0);
    }

    const responseText = buildResponseText(content);
    send({
      event: "step_update",
      step_update: {
        conversation_id: conversationId,
        step_index: 2,
        state: "DONE",
        step_type: "agent_response",
        text_delta: responseText
      }
    });
    send({
      event: "result",
      result: {
        conversation_id: conversationId,
        status: "SUCCESS",
        response: responseText,
        duration_seconds: 0.1,
        num_turns: 1
      }
    });
    process.exit(0);
  };

  if (BEHAVIOR === "interruptible-slow-task") {
    setTimeout(emitCompletion, 5000);
  } else if (BEHAVIOR === "slow-task") {
    setTimeout(emitCompletion, 400);
  } else {
    emitCompletion();
  }
});
`;
  writeExecutable(scriptPath, source);

  if (process.platform === "win32") {
    const cmdWrapper = `@echo off\r\nnode "%~dp0agy" %*\r\n`;
    fs.writeFileSync(path.join(binDir, "agy.cmd"), cmdWrapper, { encoding: "utf8" });
  }
}

export function buildEnv(binDir, homeDir = null) {
  const sep = process.platform === "win32" ? ";" : ":";
  return {
    ...process.env,
    PATH: `${binDir}${sep}${process.env.PATH}`,
    ...(homeDir
      ? {
          HOME: homeDir,
          USERPROFILE: homeDir,
          AGY_HOME: path.join(homeDir, ".gemini", "antigravity-cli")
        }
      : {})
  };
}
