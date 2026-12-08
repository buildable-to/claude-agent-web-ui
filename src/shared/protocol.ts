// Wire protocol between the browser and the server.
// Both sides import from here; the SDK types are type-only so the browser
// bundle never pulls in the Node SDK.

import type { PermissionMode, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

export type { PermissionMode, SDKMessage };

export type SessionStatus = 'starting' | 'idle' | 'running' | 'requires_action' | 'closed';

/** A durable interruption, distinct from ordinary turn completion. */
export type StoppedWorkNotice = {
  id: string;
  sessionId: string;
  reason: 'service_restart' | 'service_stop' | 'engine_exit' | 'user_stop' | 'idle_timeout';
  detectedAt: number;
  /** Last persisted evidence of activity, not an inferred crash time. */
  lastActiveAt: number;
  /** Place the notice after this persisted turn when replaying history. */
  afterMessageUuid?: string;
  /** The agent was not working when it was stopped: a card of its own (a
   *  question, an approval) was waiting for the engineer. Nothing answered
   *  it, so nothing continues it but the engineer. */
  awaitingAnswer?: boolean;
};

/** A permission question the engine is waiting on. */
export type PermissionRequest = {
  requestId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** Full prompt sentence from the engine, e.g. "Claude wants to read foo.txt". */
  title?: string;
  description?: string;
  decisionReason?: string;
  blockedPath?: string;
  /** True when the engine offered rules for "always allow". */
  canAlwaysAllow: boolean;
  createdAt: number;
};

/** The model a conversation runs on unless the engineer picks another: the
 *  newest Opus. The engine's own default follows the Claude login's plan and
 *  can be Sonnet. */
export const DEFAULT_MODEL = 'opus';

export type ModelOption = {
  value: string;
  label: string;
  description?: string;
  /** Wire id an alias resolves to, e.g. "opus" -> "claude-opus-5". */
  resolved?: string;
};

/** What the engine reports for this project before/without a session. */
export type EngineInfo = { commands: CommandInfo[]; models: ModelOption[] };

/** A slash command or skill the engine accepts in a message. */
export type CommandInfo = {
  name: string;
  description: string;
  argumentHint?: string;
};

export type SessionMeta = {
  model?: string;
  permissionMode?: PermissionMode;
  models?: ModelOption[];
  claudeCodeVersion?: string;
  tools?: string[];
  slashCommands?: string[];
  commands?: CommandInfo[];
  totalCostUsd?: number;
};

/** A file the engineer attached to a message: already uploaded
 *  (POST /api/attachments) into the desk's `attached/` folder. */
export type Attachment = {
  name: string;
  /** Relative to the desk folder, e.g. `attached/2026-10-19/beam.dxf`. */
  path: string;
  mediaType: string;
  size: number;
};

export type ClientMessage =
  /** Subscribe to a session that is already running. Answered with `attached` or `not_live`. */
  | {
      type: 'attach';
      sessionId: string;
      /** The newest message uuids the page already has (history, then live):
       *  the replay skips the main conversation up to them. */
      known?: string[];
    }
  | { type: 'detach'; sessionId: string }
  /** Start (null) or resume (id) an engine and send the first message in one go. */
  | {
      type: 'start';
      sessionId: string | null;
      text: string;
      files?: Attachment[];
      uuid?: string;
      model?: string;
      permissionMode?: PermissionMode;
      /** The app project this conversation is about (a project session id). */
      project?: string;
    }
  | { type: 'send'; sessionId: string; text: string; files?: Attachment[]; uuid?: string }
  | {
      type: 'permission';
      sessionId: string;
      requestId: string;
      behavior: 'allow' | 'deny';
      always?: boolean;
      /** For AskUserQuestion: question text -> chosen label(s), comma-separated when several. */
      answers?: Record<string, string>;
    }
  | { type: 'interrupt'; sessionId: string }
  | { type: 'set_permission_mode'; sessionId: string; mode: PermissionMode }
  | { type: 'set_model'; sessionId: string; model: string | null };

export type ServerMessage =
  | {
      type: 'attached';
      sessionId: string;
      cwd: string;
      status: SessionStatus;
      /** How long the engine has been on this turn (running or asking), in ms. */
      busyForMs?: number;
      /** Messages the live process has produced so far (no stream events),
       *  minus what the page said it has and what it never draws. */
      replay: SDKMessage[];
      pending: PermissionRequest[];
      meta: SessionMeta;
      stoppedWork: StoppedWorkNotice[];
    }
  | { type: 'not_live'; sessionId: string; stoppedWork: StoppedWorkNotice[] }
  | { type: 'work_stopped'; sessionId: string; notice: StoppedWorkNotice }
  | { type: 'message'; sessionId: string; message: SDKMessage }
  | { type: 'permission_request'; sessionId: string; request: PermissionRequest }
  | { type: 'permission_resolved'; sessionId: string; requestId: string }
  | { type: 'status'; sessionId: string; status: SessionStatus; busyForMs?: number }
  | { type: 'meta'; sessionId: string; meta: SessionMeta }
  /** The agent just changed the app's project for real (a `--real` apply finished). */
  | { type: 'project_changed'; sessionId: string; project?: string }
  /** The agent read (or saved) an element or a draft: Project Studio's Element tab can follow it. */
  | { type: 'element_focus'; sessionId: string; id: string; kind?: 'element' | 'draft' }
  | {
      type: 'error';
      sessionId?: string;
      message: string;
      /** The message was not run because the account is out of credits: the
       *  page shows the way out, not an error. `message` above still says it
       *  all in one line, for a page loaded before this field existed. */
      credits?: OutOfCredits;
    };

/** What the app said when it refused a message for lack of credits. */
export type OutOfCredits = {
  /** What happened and when credits come back, in the app's words. */
  message: string;
  /** The app's billing page. */
  url?: string;
  /** What the button to that page says, e.g. "Upgrade to Pro". */
  action?: string;
  /** The refused message, so the page can send it again as it was. */
  uuid?: string;
};

/** One row in the session list. */
export type SessionSummary = {
  sessionId: string;
  title: string;
  lastModified: number;
  createdAt?: number;
  cwd?: string;
  gitBranch?: string;
  live: boolean;
  status?: SessionStatus;
  /** Helpers still working after the main turn ended (the chat is busy
   *  though its status says idle: a restart would cut them off). */
  background?: number;
  /** The app project this conversation was started on, if any. */
  project?: string;
  /** Started from Element Studio: about the account's element library, no project. */
  scope?: 'library';
  /** A library conversation's element (its id, or `draft:<id>` while it is a
   *  draft): that element's page lists only its own conversations. */
  subject?: string;
  /** Running totals from the engine, when a turn has finished. */
  costUsd?: number;
  turns?: number;
};

/** Persisted transcript entry, as returned by GET /api/sessions/:id/messages. */
export type HistoryMessage = {
  type: 'user' | 'assistant' | 'system';
  uuid: string;
  session_id: string;
  message: unknown;
  parent_tool_use_id: string | null;
  /** When it was said (ISO), read from the saved conversation. */
  timestamp?: string;
  /** Who said a user message: `human`, or a `peer` session such as a sub-agent. */
  origin?: { kind: string };
  stoppedWork?: StoppedWorkNotice;
};

export type ServerConfig = {
  projectDir: string;
  projectName: string;
  version: string;
  /** Present in multi-account mode: who this page speaks for. */
  account?: { id: string; email?: string };
  /** The project session the page was opened on, if the token named one. */
  project?: string;
  /** The token opened the element library (Element Studio), not a project. */
  scope?: 'library';
  /** This account's Element Studio chats work from the short rule sheet: no
   *  manuals are loaded, so none is offered (no Skills menu, no "/"). */
  noSkills?: boolean;
  /** An admin reading this account's chats: no composer, nothing sent. */
  viewOnly?: boolean;
};

/** Project folder listing for the files panel. */
export type TreeNode = {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: TreeNode[];
};

export type DirectoryTree = {
  root: string;
  files: number;
  dirs: number;
  truncated: boolean;
  tree: TreeNode;
};
