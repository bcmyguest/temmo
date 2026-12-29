// One ACP session as an owned session: session/update to AG-UI events, permission requests to cards, runs, cancel,
// config and models. Moved out of runner/adapters/cursor.mjs so every ACP agent shares it.
import { randomUUID } from "node:crypto";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../config.ts";
import { EVENT_PREFIX } from "../names.ts";
import { errorText, type AcpConnection } from "./connection.ts";
import { answerOptionId, grantKey, permissionQuestion, selectPermissionOptionId } from "./permission.ts";
import { flattenSelectChoices, modelConfigOption, sessionModels, type SessionModels } from "./sessionConfig.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- ACP messages and session state are agent JSON read field by field
type Json = any;

/**
 * The state these functions read and write. An adapter builds it and may add fields of its own.
 * harness names the thread and log lines ("cursor"); title is the name in an error text ("Cursor").
 */
export interface AcpSession {
  harness: string;
  title: string;
  sessionId: string | null;
  run: Json;
  approvals: Map<string, Json>;
  tools: Map<string, Json>;
  ctx: Json;
  // Grant keys (permission.ts grantKey) the operator allowed for the rest of this session.
  grants: Set<string>;
  // True while session/load replays history; the replay is dropped.
  loading: boolean;
  configOptions: Json;
  modelState: Json;
  init: Json;
  model?: string;
  // Why a tool call needs no card ("temmo tool"), or "" to ask.
  autoAllow?: (toolCallName: string, request: Json) => string;
  /** Whether a "for this session" yes may be kept for this tool call; absent means yes. */
  sessionGrant?: (toolCall: Json) => boolean;
  // A run's trace recorder and its export, for an adapter that keeps one.
  newTrace?: (session: AcpSession) => Json;
  exportRun?: (run: Json, status: string) => void;
  [field: string]: Json;
}

const APPROVAL_REQUESTED = `${EVENT_PREFIX}approval-requested`;
const APPROVAL_RESOLVED = `${EVENT_PREFIX}approval-resolved`;
const TOOL_TIMEOUT_MS = 60_000;

export const threadOf = (session: AcpSession): string => `${session.harness}#${sessionLabel(session.sessionId)}`;

/** Configured MCP servers in the ACP McpServer shape: an ACP array as given, or an mcp.json `mcpServers` record converted. */
export function acpMcpServers(configured: Json): Json[] {
  if (Array.isArray(configured)) return configured.filter((s) => s && typeof s.name === "string" && s.name);
  if (!configured || typeof configured !== "object") return [];
  const pairs = (record: Json) => Object.entries(record ?? {}).map(([name, value]) => ({ name, value: String(value) }));
  return Object.entries(configured).map(([name, s]: [string, Json]) => {
    if (typeof s?.url === "string") return { type: s.type === "sse" ? "sse" : "http", name, url: s.url, headers: pairs(s.headers) };
    if (typeof s?.command === "string") return { name, command: s.command, args: Array.isArray(s.args) ? s.args.map(String) : [], env: pairs(s.env) };
    return null;
  }).filter(Boolean);
}

/** The servers an agent can take: stdio always, http and sse only when initialize advertised that transport. */
export function supportedMcpServers(servers: Json[], mcpCapabilities: Json = {}): Json[] {
  return servers.filter((s) => (s.type === "http" ? mcpCapabilities.http === true : s.type === "sse" ? mcpCapabilities.sse === true : true));
}

/** session/resume when the agent advertises it (no replay), else session/load; null when it offers neither. */
export function resumeMethod(session: AcpSession): "session/resume" | "session/load" | null {
  const caps = session.init?.agentCapabilities ?? {};
  if (caps.sessionCapabilities?.resume != null) return "session/resume";
  return caps.loadSession === true ? "session/load" : null;
}

/** Keeps what a session/new, load, resume or set_config_option response says about config options and models. */
export function adoptConfig(session: AcpSession, response: Json): void {
  if (Array.isArray(response?.configOptions)) session.configOptions = response.configOptions;
  if (response?.models && typeof response.models === "object") session.modelState = response.models;
  session.model ||= sessionModels({ configOptions: session.configOptions, models: session.modelState }).current;
}

/** Serves the one client method temmo implements, session/request_permission; any other answers -32601. */
export function handleRequest(session: AcpSession, conn: AcpConnection, message: Json): void {
  if (message.method === "session/request_permission") return askPermission(session, conn, message);
  conn.replyError(message.id, -32601, `temmo does not serve ${message.method}`);
}

/** Maps one session/update to the run's events; any other notification is ignored. */
export function handleNotify(session: AcpSession, method: string, params: Json): void {
  if (method !== "session/update") return;
  // session/load replays the whole conversation as session/update before it answers. The runner already holds that
  // history (durable log and bus), so the replay is dropped on purpose; the session is idle once load answers.
  if (session.loading) return;
  const update = params.update ?? {};
  if (update.sessionUpdate === "config_option_update") return adoptConfig(session, update);
  if (!session.run) return;
  const run = session.run;
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      if (update.content?.type === "text" && typeof update.content.text === "string") run.text += update.content.text;
      return;
    case "tool_call": {
      if (typeof update.toolCallId !== "string") return;
      flushText(session, run);
      // cursor-agent opens a call with an empty rawInput ("Terminal", "Read") and fills the real input in a later
      // tool_call_update, so the row waits for that: one chunk per call, carrying the command, path or pattern.
      session.tools.set(update.toolCallId, { name: update.title || update.kind || "tool", shown: false, input: update.rawInput });
      run.trace?.toolStart(update.toolCallId, update.title || update.kind || "tool");
      emitCall(session, update.toolCallId, update.rawInput);
      return;
    }
    case "tool_call_update": {
      if (typeof update.toolCallId !== "string") return;
      const known = session.tools.get(update.toolCallId) ?? { name: "tool", shown: false };
      session.tools.set(update.toolCallId, known);
      if (toolInput(update)) known.input = update.rawInput;
      const done = ["completed", "failed"].includes(update.status);
      // A call that finishes without ever carrying an input still gets its row, so its result has a call to pair with.
      emitCall(session, update.toolCallId, known.input, done ? "{}" : "");
      if (!done) return;
      const failed = update.status === "failed";
      run.trace?.toolEnd(update.toolCallId, { name: known.name, input: known.input, failed });
      session.ctx.emit({
        type: EventType.TOOL_CALL_RESULT, toolCallId: update.toolCallId, messageId: `${update.toolCallId}:result`, role: "tool",
        content: resultText(update, failed),
        metadata: { temmo: { toolCallName: known.name, failed } },
      });
      session.tools.delete(update.toolCallId);
      return;
    }
    default:
      return;
  }
}

// A question-shaped request (Cursor's ask_question fallback) becomes a question card; a tool the adapter or the
// operator already allowed is answered here; anything else becomes an approval card.
function askPermission(session: AcpSession, conn: AcpConnection, message: Json): void {
  const request = message.params ?? {};
  const toolCall = request.toolCall ?? {};
  const toolCallName = toolCall.title || toolCall.kind || "tool";
  const question = permissionQuestion(request);
  const key = grantKey(toolCall);
  // Where a title does not name one tool, a session grant would cover tools the operator never saw.
  const grantable = session.sessionGrant?.(toolCall) ?? true;
  const why = question ? "" : session.autoAllow?.(toolCallName, request) ?? "";
  if (why) {
    const optionId = selectPermissionOptionId(request, "accept");
    if (optionId) {
      conn.reply(message.id, { outcome: { outcome: "selected", optionId } });
      session.ctx.log(`${session.harness}: allowed ${why} ${toolCallName}`);
      return;
    }
  }
  if (!question && grantable && session.grants.has(key)) {
    const optionId = selectPermissionOptionId(request, "acceptForSession");
    if (optionId) {
      conn.reply(message.id, { outcome: { outcome: "selected", optionId } });
      session.ctx.log(`${session.harness}: allowed ${toolCallName} for this session (${key})`);
      return;
    }
  }
  const interruptId = randomUUID();
  session.approvals.set(interruptId, { rpcId: message.id, conn, request, question, key, grantable });
  if (question) {
    session.ctx.emit({
      type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
      value: { interruptId, reason: "question", toolCallId: toolCall.toolCallId, toolCallName: "AskQuestion", summary: question.question.question, questions: [question.question] },
    });
    return;
  }
  // The card names what will run: the input the call carried, else its title, which for a shell call is the command.
  const detail = toolCall.rawInput && Object.keys(toolCall.rawInput).length ? JSON.stringify(toolCall.rawInput).slice(0, 1000) : String(toolCall.title ?? "").slice(0, 300);
  session.ctx.emit({
    type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
    value: { interruptId, reason: "tool_approval", toolCallId: toolCall.toolCallId, toolCallName, summary: detail ? `${toolCallName}: ${detail}` : toolCallName },
  });
}

// The option a decision picks and its resolve reason: a question's chosen label (else its skip), or allow once,
// allow for the session (scope "session", remembered in session.grants), or reject once.
function chosenOption(session: AcpSession, approval: Json, decision: Json) {
  const allow = decision.behavior === "allow";
  if (approval.question) {
    const picked = allow ? answerOptionId(approval.question, decision.answers) : undefined;
    if (picked) return { optionId: picked, reason: "answered" };
    return { optionId: approval.question.skipOptionId ?? selectPermissionOptionId(approval.request, "decline"), reason: "denied" };
  }
  const always = allow && decision.scope === "session" && approval.grantable;
  const optionId = selectPermissionOptionId(approval.request, always ? "acceptForSession" : allow ? "accept" : "decline");
  // Keep the grant only when the agent actually granted the session. `selectPermissionOptionId` falls back to
  // allow_once when the request offers no allow_always, and recording the key then made temmo answer the call itself
  // on the next turn while Cursor still asked: the prompt came back even though temmo believed it was allowed.
  const granted = always && approval.request.options?.some((o: Json) => o.kind === "allow_always" && o.optionId === optionId);
  if (granted) {
    session.grants.add(approval.key);
    // Record it so the next turn's adapter, which is a new process, answers this key itself.
    session.ctx.grant?.(approval.key);
  }
  return { optionId, reason: allow ? "allowed" : "denied" };
}

/** Answers the agent's open permission request with the operator's decision and publishes how it resolved. */
export function respond(session: AcpSession, interruptId: string, decision: Json): void {
  const approval = session.approvals.get(interruptId);
  if (!approval) return;
  session.approvals.delete(interruptId);
  const { optionId, reason } = chosenOption(session, approval, decision);
  if (optionId) {
    approval.conn.reply(approval.rpcId, { outcome: { outcome: "selected", optionId } });
    session.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId, status: "resolved", reason } });
  } else {
    approval.conn.reply(approval.rpcId, { outcome: { outcome: "cancelled" } });
    session.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId, status: "cancelled", reason: "cancelled" } });
  }
}

/** Denies every open card, as a cancel, a finished run and a close do. */
export function cancelApprovals(session: AcpSession): void {
  for (const interruptId of [...session.approvals.keys()]) respond(session, interruptId, { behavior: "deny" });
}

function flushText(session: AcpSession, run: Json): void {
  if (!run.text) return;
  session.ctx.emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: `${run.runId}:m${++run.messageSeq}`, role: "assistant", delta: run.text });
  run.text = "";
}

function endRun(session: AcpSession, run: Json, outcome: string): void {
  session.exportRun?.(run, outcome === "success" ? "ok" : outcome);
  flushText(session, run);
  cancelApprovals(session);
  session.run = null;
  session.ctx.emit({ type: EventType.RUN_FINISHED, threadId: threadOf(session), runId: run.runId, outcome: { type: outcome } });
}

function failRun(session: AcpSession, run: Json, error: Json): void {
  session.exportRun?.(run, "error");
  cancelApprovals(session);
  session.run = null;
  // The message carries the ACP code, data and stderr tail too, so a limit classifier sees everything the error had.
  const text = errorText(error);
  session.ctx.emit({ type: EventType.RUN_ERROR, message: text, metadata: { temmo: { runId: run.runId, ...(error?.code !== undefined ? { code: error.code } : {}) } } });
}

/** Starts a run with session/prompt; it ends as RUN_FINISHED when the prompt answers and RUN_ERROR when it fails or the agent dies. */
export function startRun(session: AcpSession, conn: AcpConnection, input: { text: string }) {
  if (session.run) throw new Error(`a ${session.harness} run is already running`);
  if (conn.dead) throw conn.dead;
  const runId = randomUUID();
  const run = { runId, text: "", messageSeq: 0, trace: session.newTrace?.(session) };
  session.run = run;
  session.ctx.emit({
    type: EventType.RUN_STARTED, threadId: threadOf(session), runId,
    input: { threadId: threadOf(session), runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
  });
  conn.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: input.text }] }, null)
    .then((result) => endRun(session, run, result?.stopReason === "cancelled" ? "cancelled" : "success"),
      (error) => failRun(session, run, error));
  return { runId };
}

/** Asks the agent to stop the running run and denies its open cards; the run ends when session/prompt answers `cancelled`. */
export function cancelRun(session: AcpSession, conn: AcpConnection): void {
  if (!session.run) return;
  conn.notify("session/cancel", { sessionId: session.sessionId });
  cancelApprovals(session);
}

// How long an interrupted run gets to end before its agent is killed; with the kill grace it fits the runner's 10 s close wait.
export const CANCEL_GRACE_MS = 5_000;

/**
 * interrupt() for an adapter handle: cancel the run, then kill the agent if the run has not ended after
 * CANCEL_GRACE_MS. The runner's close waits for the run to end, so a run the agent never ends would
 * otherwise keep its process on the host forever.
 */
export function interruptRun(session: AcpSession, conn: AcpConnection): void {
  const run = session.run;
  cancelRun(session, conn);
  if (run) setTimeout(() => { if (session.run === run) conn.kill(); }, CANCEL_GRACE_MS).unref();
}

/**
 * session/set_config_option on the model option the session advertised, else the unstable session/set_model (an agent
 * without it answers -32601). cursor-agent 2026.11.22 implements both (its set_model calls set_config_option with configId "model"); not called live.
 */
export async function setModel(session: AcpSession, conn: AcpConnection, modelId: string): Promise<void> {
  if (conn.dead) throw conn.dead;
  if (session.run) throw new Error(`the ${session.title} session must be idle to switch models`);
  const option = modelConfigOption(session.configOptions);
  if (option) {
    const values = flattenSelectChoices(option.options).map((c) => c.value);
    // Cursor takes bracket overrides on a listed model, as `<model>[effort=high]` (`agent --help`, --model).
    if (values.length && !values.includes(modelId) && !values.includes(modelId.replace(/\[[^\]]*\]$/, ""))) throw new Error(`the ${session.title} session offers no model ${modelId}`);
    adoptConfig(session, await conn.request("session/set_config_option", { sessionId: session.sessionId, configId: option.id, value: modelId }, TOOL_TIMEOUT_MS));
  } else {
    await conn.request("session/set_model", { sessionId: session.sessionId, modelId }, TOOL_TIMEOUT_MS);
  }
  session.model = modelId;
}

/** The session's models as the agent listed them in its last session response. */
export function modelsOf(session: AcpSession): SessionModels {
  return sessionModels({ configOptions: session.configOptions, models: session.modelState });
}

/**
 * One TOOL_CALL_CHUNK per call, emitted the first time there is something to show: cursor-agent's opening tool_call
 * carries rawInput {}, and its next update carries the command. A row sent twice would show as two calls in the UI.
 */
function emitCall(session: AcpSession, toolCallId: string, input: Json, fallback?: string): void {
  const known = session.tools.get(toolCallId);
  if (!known || known.shown) return;
  const body = toolInput({ rawInput: input }) || fallback || "";
  if (!body) return;
  known.shown = true;
  session.ctx.emit({ type: EventType.TOOL_CALL_CHUNK, toolCallId, toolCallName: known.name, delta: body });
}

// Text of a finished tool call: the text content blocks, else the raw output, else a status word.
function resultText(update: Json, failed: boolean): string {
  const blocks = Array.isArray(update.content) ? update.content : [];
  const text = blocks.map((b: Json) => (b?.type === "content" && b.content?.type === "text" ? b.content.text : "")).join("");
  if (text) return text;
  // A shell call's rawOutput is the object {exitCode, stdout, stderr} (the Cursor CLI) or
  // {output: <byte array>, output_for_prompt, exit_code} (Grok Build); both are shown as text, not as JSON.
  const raw = update.rawOutput;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (typeof raw.stdout === "string" || typeof raw.stderr === "string") {
      return [raw.stdout, raw.stderr].filter((part) => typeof part === "string" && part).join("\n") || `exit ${raw.exitCode ?? 0}`;
    }
    if (typeof raw.output_for_prompt === "string") return raw.output_for_prompt;
    if (typeof raw.output === "string") return raw.output;
    // Grok Build sends the same text as a byte array when output_for_prompt is absent.
    const bytes = Array.isArray(raw.output) ? raw.output : null;
    if (bytes?.length && bytes.every((b: Json) => Number.isInteger(b) && b >= 0 && b <= 255)) return Buffer.from(bytes).toString("utf8");
  }
  if (typeof raw === "string" && raw) return raw;
  if (raw && typeof raw === "object") return JSON.stringify(raw, null, 2);
  return failed ? "failed" : "completed";
}

/**
 * The tool input a tool_call_update carries, as the JSON text of a TOOL_CALL_CHUNK delta, or "". cursor-agent sends
 * the opening tool_call with rawInput {} and fills the real input in a later update, so a row is only readable once
 * this arrives: `{"command":"ls -1 | head -3"}` for a shell call, a path for a read, a pattern for a search.
 */
function toolInput(update: Json): string {
  const input = update.rawInput;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  return Object.keys(input).length ? JSON.stringify(input, null, 2) : "";
}
