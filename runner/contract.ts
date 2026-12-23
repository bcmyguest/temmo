// Constants and validators of the owned-session contract (docs/owned-sessions-contract.md, runner/types.d.ts).
import { EventType } from "@ag-ui/core";
import { EventSchema } from "@ag-ui/core/schemas";
import { acpAgent } from "../lib/acp-agents.ts";
import { ALLOW_HOST_AGENT_ENV } from "../lib/agent-guard.ts";
import { EVENT_PREFIX, isEvent, ourMetadata } from "../lib/names.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- events and permission settings are adapter JSON checked field by field
type Json = any;

export const HARNESSES = ["claude", "codex", "cursor", "opencode", "pi"];
export const PERMISSION_MODES = ["supervised", "accept-edits", "auto", "full-access"];
export const PLACES = ["folder", "worktree", "openshell"];
export const EVENT_TYPES = [
  EventType.RUN_STARTED, EventType.TEXT_MESSAGE_CONTENT, EventType.TEXT_MESSAGE_CHUNK, EventType.TOOL_CALL_CHUNK,
  EventType.TOOL_CALL_RESULT, EventType.STEP_STARTED, EventType.STEP_FINISHED, EventType.STATE_DELTA,
  EventType.CUSTOM, EventType.RUN_FINISHED, EventType.RUN_ERROR,
];
export const APPROVAL_REQUESTED = `${EVENT_PREFIX}approval-requested`;
export const APPROVAL_RESOLVED = `${EVENT_PREFIX}approval-resolved`;
export const NOTICE = `${EVENT_PREFIX}notice`;
export const ERROR = `${EVENT_PREFIX}error`;
// A harness limit: value is a lib/limits.ts classification. The runner alerts once per session and window.
export const LIMIT = `${EVENT_PREFIX}limit`;
// One harness usage report: value is {key, role, model, tok} (lib/turn-usage.ts). The runner accumulates it per turn, never publishes it.
export const TURN_USAGE = `${EVENT_PREFIX}turn-usage`;
// A harness's plan usage: value is a lib/account-usage.ts report. The runner records the latest per window, never publishes it.
export const ACCOUNT_USAGE = `${EVENT_PREFIX}account-usage`;
export const RESOLVE_REASONS = ["allowed", "denied", "answered", "cancelled"];
export const STATE_PATHS = ["/contextTokens", "/contextWindow", "/model", "/permissionMode"];

// Codex values follow T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.), CodexAdapterV2.ts L751-L800 at 5935157.
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime harness or mode name
export const PERMISSION_TABLE: Record<string, Record<string, Json>> = {
  claude: {
    supervised: { permissionMode: "default" },
    "accept-edits": { permissionMode: "acceptEdits" },
    auto: { permissionMode: "auto" },
    "full-access": { permissionMode: "bypassPermissions" },
  },
  codex: {
    supervised: { approvalPolicy: "untrusted", approvalsReviewer: "user", sandboxPolicy: { type: "readOnly" } },
    "accept-edits": { approvalPolicy: "on-request", approvalsReviewer: "user", sandboxPolicy: { type: "workspaceWrite" } },
    auto: { approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandboxPolicy: { type: "workspaceWrite" } },
    "full-access": {
      approvalPolicy: { granular: { mcp_elicitations: true, request_permissions: false, rules: false, sandbox_approval: false, skill_approval: false } },
      approvalsReviewer: "user", sandboxPolicy: { type: "dangerFullAccess" },
    },
  },
  opencode: {
    supervised: { autoReply: [], reply: "once" },
    "accept-edits": { autoReply: ["edit"], reply: "once" },
    "full-access": { autoReply: ["*"], reply: "once" },
  },
  // pi has no approvals of its own; the temmo extension asks before these tools and the adapter answers the rest.
  pi: {
    supervised: { ask: ["bash", "edit", "write"] },
    "accept-edits": { ask: ["bash"] },
    "full-access": { ask: [] },
  },
  cursor: {
    supervised: { force: false },
    // Cursor's own classifier runs safe calls and asks for the rest (`--auto-review`, "Smart Auto"): the middle ground
    // between an approval per call and no approvals.
    auto: { autoReview: true },
    // Run everything. OpenShell is the boundary; on the host it needs TEMMO_ALLOW_HOST_AGENT=1, like the other harnesses.
    "full-access": { force: true, requiresPlace: "openshell" },
  },
};

// A configured ACP agent (lib/acp-agents.ts): a card per request, or the runner allows every tool request itself.
// Full access has no sandbox to run in yet, so it needs TEMMO_ALLOW_HOST_AGENT=1 on the runner.
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime mode name
export const ACP_PERMISSION: Record<string, Json> = {
  supervised: { force: false },
  "full-access": { force: true, requiresPlace: "openshell" },
};
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime harness or mode name
export const DEFAULT_PERMISSION: Record<string, string> = { claude: "auto", codex: "auto", cursor: "supervised", opencode: "supervised", pi: "supervised" };
export const OPENSHELL_PERMISSION = "full-access";
// The runner mode each Claude --permission-mode value names; dontAsk and plan have no runner mode.
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime harness or mode name
export const CLAUDE_CLI_MODES: Record<string, string> = { default: "supervised", acceptEdits: "accept-edits", auto: "auto", bypassPermissions: "full-access" };
export const APPROVAL_TIMEOUT_MIN = 30;
const APPROVAL_TIMEOUT_MAX_MIN = 12 * 60;

/** The mode a session starts in when the caller names none: full-access in OpenShell, else the harness default. */
export const defaultPermission = (harness: string, place: string = "folder"): string => (place === "openshell" ? OPENSHELL_PERMISSION : DEFAULT_PERMISSION[harness] ?? "supervised");

/** The runner mode for a Claude --permission-mode value, or null when the runner has none for it. */
export const runnerModeOfClaude = (flag: string): string | null => (Object.hasOwn(CLAUDE_CLI_MODES, flag) ? CLAUDE_CLI_MODES[flag] : null);

/** Milliseconds an owned approval waits before the runner denies it: TEMMO_APPROVAL_TIMEOUT_MIN (default 30, at most 12 h, the cache window of an operator-run ntfy server). */
export function approvalTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const minutes = Number(env.TEMMO_APPROVAL_TIMEOUT_MIN);
  return (Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, APPROVAL_TIMEOUT_MAX_MIN) : APPROVAL_TIMEOUT_MIN) * 60_000;
}

/**
 * The settings a harness gets for a mode, or an error string when the pair is not allowed. A mode bound to one place
 * (Cursor's run-everything) is also allowed on the host when the runner has TEMMO_ALLOW_HOST_AGENT=1, the same
 * allowance the other harnesses' full-access gets.
 */
export function permissionSettings(harness: string, mode: string, place: string = "folder", env: NodeJS.ProcessEnv = process.env): { error: string; settings?: undefined } | { settings: Json; error?: undefined } {
  const agent = Object.hasOwn(PERMISSION_TABLE, harness) ? undefined : acpAgent(harness, env);
  if (agent?.asks === false && mode === "supervised") return { error: `${harness} runs tools without asking, so it has no supervised mode; start it in full-access` };
  const table = Object.hasOwn(PERMISSION_TABLE, harness) ? PERMISSION_TABLE[harness] : agent ? ACP_PERMISSION : undefined;
  const settings = table && Object.hasOwn(table, mode) ? table[mode] : undefined;
  if (!settings) return { error: `${harness} has no permission mode ${mode}` };
  if (settings.requiresPlace && settings.requiresPlace !== place && env[ALLOW_HOST_AGENT_ENV] !== "1") {
    return { error: `${harness} ${mode} runs only in ${settings.requiresPlace}; set ${ALLOW_HOST_AGENT_ENV}=1 on the runner to allow it on the host` };
  }
  return { settings };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** Null for a supported AG-UI event with the fields the runner uses. */
export function eventProblem(e: Json): string | null | undefined {
  if (!e || typeof e !== "object" || !EVENT_TYPES.includes(e.type)) return "unknown event type";
  if (!EventSchema.safeParse(e).success) return "invalid AG-UI event";
  if (e.subagentRunId !== undefined && !isText(e.subagentRunId)) return "bad subagent run ID";
  const meta = ourMetadata(e.metadata);
  switch (e.type) {
    case EventType.RUN_STARTED:
      return isText(e.threadId) && isText(e.runId) ? null : "threadId and runId required";
    case EventType.RUN_FINISHED:
      return isText(e.threadId) && isText(e.runId) && [undefined, "success", "cancelled"].includes(e.outcome?.type)
        ? null : "invalid run finish";
    case EventType.RUN_ERROR:
      return isText(meta?.runId) && isText(e.message) ? null : "runId and message required";
    case EventType.TEXT_MESSAGE_CONTENT:
    case EventType.TEXT_MESSAGE_CHUNK:
      return isText(e.messageId) && typeof e.delta === "string" ? null : "messageId and delta required";
    case EventType.TOOL_CALL_CHUNK:
      return isText(e.toolCallId) && isText(e.toolCallName) ? null : "toolCallId and toolCallName required";
    case EventType.TOOL_CALL_RESULT:
      return isText(e.toolCallId) && isText(e.messageId) ? null : "toolCallId and messageId required";
    case EventType.STEP_STARTED:
    case EventType.STEP_FINISHED:
      return isText(e.stepName) ? null : "stepName required";
    case EventType.STATE_DELTA:
      return e.delta.length && e.delta.every((op: Json) => ["add", "replace", "remove"].includes(op.op) && STATE_PATHS.includes(op.path))
        ? null : "delta must patch known paths";
    case EventType.CUSTOM:
      return customProblem(e);
  }
}

function customProblem({ name, value }: Json): string | null {
  if (isEvent(name, NOTICE) || isEvent(name, ERROR)) return isText(value) ? null : "event text required";
  if (isEvent(name, LIMIT)) return isText(value?.harness) ? null : "invalid limit";
  if (isEvent(name, APPROVAL_REQUESTED)) {
    return isText(value?.interruptId) && ["tool_approval", "question"].includes(value.reason) &&
      isText(value.toolCallName) && typeof value.summary === "string" ? null : "invalid approval request";
  }
  if (isEvent(name, APPROVAL_RESOLVED)) {
    return isText(value?.interruptId) && ["resolved", "cancelled"].includes(value.status) && RESOLVE_REASONS.includes(value.reason)
      ? null : "invalid approval resolution";
  }
  if (isEvent(name, TURN_USAGE)) {
    const t = value?.tok;
    return isText(value?.key) && ["main", "subagent", "compaction", "title"].includes(value.role) &&
      ["input", "cw5", "cw1", "cacheRead", "output"].every((k) => Number.isSafeInteger(t?.[k]) && t[k] >= 0)
      ? null : "invalid turn usage";
  }
  if (isEvent(name, ACCOUNT_USAGE)) {
    return isText(value?.harness) && Array.isArray(value.windows) && value.windows.length &&
      value.windows.every((w: Json) => isText(w?.key) && (w.percent === null || Number.isFinite(w.percent))) ? null : "invalid account usage";
  }
  return "unknown custom event";
}
