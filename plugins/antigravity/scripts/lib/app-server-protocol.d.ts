export interface ClientInfo {
  title: string;
  name: string;
  version: string;
}

export interface InitializeCapabilities {
  experimentalApi?: boolean;
  requestAttestation?: boolean;
  optOutNotificationMethods?: string[];
}

export interface InitializeParams {
  clientInfo: ClientInfo;
  capabilities: InitializeCapabilities;
}

export interface InitializeResponse {
  userAgent: string;
}

export type ReviewTarget =
  | { type: "uncommittedChanges" }
  | { type: "baseBranch"; branch: string }
  | { type: "custom"; label?: string };

export interface Thread {
  id: string;
  agyConversationId?: string | null;
  preview?: string;
  ephemeral?: boolean;
  modelProvider?: string;
  createdAt?: number;
  updatedAt?: number;
  status?: { type: string };
  path?: string | null;
  cwd?: string;
  cliVersion?: string;
  source?: string;
  agentNickname?: string | null;
  agentRole?: string | null;
  gitInfo?: unknown;
  name?: string | null;
  turns?: Turn[];
}

export interface Turn {
  id: string;
  status: string;
  items?: ThreadItem[];
  error?: { message: string; code?: string | number } | null;
}

export type ThreadItem =
  | {
      type: "agentMessage";
      id: string;
      text?: string;
      phase?: string | null;
    }
  | {
      type: "reasoning";
      id: string;
      summary?: Array<string | { text?: string }> | string;
      content?: unknown[];
    }
  | {
      type: "enteredReviewMode";
      id: string;
      review?: string;
    }
  | {
      type: "exitedReviewMode";
      id: string;
      review?: string;
    }
  | {
      type: "commandExecution";
      id: string;
      command: string;
      status?: string;
      exitCode?: number | string | null;
    }
  | {
      type: "fileChange";
      id: string;
      status?: string;
      changes: Array<{ path: string; kind?: string }>;
    }
  | {
      type: "mcpToolCall";
      id: string;
      server: string;
      tool: string;
      status?: string;
    }
  | {
      type: "dynamicToolCall";
      id: string;
      tool: string;
      status?: string;
    }
  | {
      type: "collabAgentToolCall";
      id: string;
      tool: string;
      status?: string;
      senderThreadId?: string;
      receiverThreadIds?: string[];
      prompt?: string;
      agentsStates?: Record<string, { status: string; message?: string }>;
    }
  | {
      type: "webSearch";
      id: string;
      query: string;
      status?: string;
    };

export interface UserInput {
  type: "text";
  text: string;
  text_elements?: unknown[];
}

export interface ThreadStartParams {
  cwd: string;
  model?: string | null;
  approvalPolicy?: string;
  sandbox?: string;
  serviceName?: string;
  ephemeral?: boolean;
}

export interface ThreadStartResponse {
  thread: Thread;
  model?: string | null;
  modelProvider?: string | null;
  cwd?: string;
  approvalPolicy?: string;
  sandbox?: unknown;
  reasoningEffort?: string | null;
}

export interface ThreadResumeParams {
  threadId: string;
  cwd: string;
  model?: string | null;
  approvalPolicy?: string;
  sandbox?: string;
}

export interface ThreadResumeResponse {
  thread: Thread;
  model?: string | null;
  modelProvider?: string | null;
  cwd?: string;
  approvalPolicy?: string;
  sandbox?: unknown;
  reasoningEffort?: string | null;
}

export interface ThreadSetNameParams {
  threadId: string;
  name: string;
}

export type ThreadSetNameResponse = Record<string, never>;

export interface ThreadListParams {
  cwd?: string;
  limit?: number;
  sortKey?: string;
  sourceKinds?: string[];
  searchTerm?: string;
}

export interface ThreadListResponse {
  data: Thread[];
  nextCursor?: string | null;
}

export interface ReviewStartParams {
  threadId: string;
  delivery?: "inline" | "detached";
  target: ReviewTarget;
  model?: string | null;
}

export interface ReviewStartResponse {
  turn: Turn;
  reviewThreadId?: string;
}

export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  model?: string | null;
  effort?: string | null;
  outputSchema?: Record<string, unknown> | null;
}

export interface TurnStartResponse {
  turn: Turn;
}

export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

export type TurnInterruptResponse = Record<string, never>;

export interface ExternalAgentConfigImportParams {
  migrationItems: Array<{
    itemType: string;
    description?: string;
    cwd?: string | null;
    details: {
      plugins?: unknown[];
      sessions?: Array<{ path: string; cwd?: string; title?: string | null }>;
      mcpServers?: unknown[];
      hooks?: unknown[];
      subagents?: unknown[];
      commands?: unknown[];
    };
  }>;
}

export type ExternalAgentConfigImportResponse = Record<string, never>;

export interface AccountReadParams {
  refreshToken?: boolean;
}

export interface AccountReadResponse {
  account: { type: string; email?: string | null; planType?: string | null; project?: string | null } | null;
  requiresGoogleAuth: boolean | null;
}

export interface ConfigReadParams {
  includeLayers?: boolean;
  cwd?: string;
}

export interface ConfigReadResponse {
  config: Record<string, unknown>;
  origins?: Record<string, unknown>;
}

export type AppServerNotification = {
  method: string;
  params: Record<string, any>;
};

export type AppServerNotificationHandler = (message: AppServerNotification) => void;

export interface AntigravityAppServerClientOptions {
  env?: NodeJS.ProcessEnv;
  clientInfo?: ClientInfo;
  capabilities?: InitializeCapabilities;
  brokerEndpoint?: string;
  disableBroker?: boolean;
  reuseExistingBroker?: boolean;
}

export interface AppServerMethodMap {
  initialize: { params: InitializeParams; result: InitializeResponse };
  "account/read": { params: AccountReadParams; result: AccountReadResponse };
  "config/read": { params: ConfigReadParams; result: ConfigReadResponse };
  "externalAgentConfig/import": { params: ExternalAgentConfigImportParams; result: ExternalAgentConfigImportResponse };
  "thread/start": { params: ThreadStartParams; result: ThreadStartResponse };
  "thread/resume": { params: ThreadResumeParams; result: ThreadResumeResponse };
  "thread/name/set": { params: ThreadSetNameParams; result: ThreadSetNameResponse };
  "thread/list": { params: ThreadListParams; result: ThreadListResponse };
  "review/start": { params: ReviewStartParams; result: ReviewStartResponse };
  "turn/start": { params: TurnStartParams; result: TurnStartResponse };
  "turn/interrupt": { params: TurnInterruptParams; result: TurnInterruptResponse };
}

export type AppServerMethod = keyof AppServerMethodMap;
export type AppServerRequestParams<M extends AppServerMethod> = AppServerMethodMap[M]["params"];
export type AppServerResponse<M extends AppServerMethod> = AppServerMethodMap[M]["result"];
