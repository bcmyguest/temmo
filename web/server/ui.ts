import { SEND_CONFIRMATION } from "../lib/send-confirmation.js";
import { landReviews, mergeReview, openableReviews, reviewKey, type Receipt } from "./land-reviews.ts";
import { HOST_CHECKOUT, LandRefused, deployedField, heldAnswer, hostLand, mergeHold } from "../../lib/land.ts";
import { FORGE_FLAG, forgeEnabled, forgeFixed } from "../../lib/forge.ts";
import { hostPrFlow, type PrProject, type TaskLike } from "../../lib/pr-flow.ts";
import { isProjectPaused, PROJECT_PAUSED, setProjectPaused } from "../../lib/project-pause.ts";
import { FACTORY_STATES, NOTHING_TO_DRAIN, factoryOn, factoryState, factorySwitch, setFactoryOn, setFactoryState, type FactoryState, type FactoryStateName } from "../../lib/factory-switch.ts";
import { writeFactoryPlan } from "../../lib/factory-plan.ts";
import { factoryStatus } from "../../lib/factory-status.ts";
import { createCompareApi } from "./compare-api.ts";
import { factoryHomeApi } from "./factory-home-api.ts";
import { createFactorySteps } from "./factory-steps.ts";
import { factoryStatusApi } from "./factory-status-api.ts";
import { cardContext, sessionContext } from "../../lib/session-context.ts";
import { readAccountUsage, usageWarnPercent } from "../../lib/account-usage.ts";
import { openRepo, OpenRepoError, repoChoices } from "../../lib/open-repo.ts";
import { terminalHasDraft } from "../../lib/terminal-draft.ts";
import { EventType } from "@ag-ui/core";
import { AUTO_SCOPES, DEFAULT_MODE, MODES, latestMode, operatorPrompt, projectRecord, publishAfk, saveProjectMode, publishMode as publishModeAll, withoutAgentNotes, type ModeRecord } from "../../lib/mode.ts";
import { DEFAULT_AWAY, explainMode, isIdleMinutes, AWAY_MODES } from "../../lib/mode-record.ts";
import { buildEvent, encodeEnvelope, envelopeToEvent, projectEvent, readWireRecord } from "../../lib/agui.ts";
import { ACTIVITY_BATCH, STREAM_ERROR } from "../lib/ui-events.js";
import { STATE_CHANGES, STATE_FRAME, indexState, stateChanges } from "../lib/state-changes.js";
import { execFile } from "node:child_process";
import { mkdirSync, watch } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { buzzes, readAlertLevel, writeAlertLevel } from "../../lib/alerts.ts";
import { MAX_BODY_CHARS, autoDefaults, claudePermissionSetting, hostStartsAllowed, loadConfig, loadProjects, activityTopic, startDefaultSetting, startPlaceSetting, broadcastTopic, configDir, stateDir, inboxTopic, receiptsTopic, statusTopic, threadTopic, SESSION_LABEL, isGithubLogin, isValidName } from "../../lib/config.ts";
import { ACTIVITY_TYPES } from "../../lib/activity.ts";
import { formatInbox, stripControl } from "../../lib/format.ts";
import { createDecisions, outcomes, replyBy } from "./decisions.ts";
import { RESEND_MS, publishKey } from "../../lib/bus-resend.ts";
import { withOperatorToken } from "../../lib/operator-token.ts";
import { ensureApprovalKey, signApproval } from "../../lib/approval-signer.ts";
import { approvalInputHash } from "../../lib/signed-approval.ts";
import { signedSummary } from "../../lib/approval-request.ts";
import { MESSAGE_MAX_BYTES, latestStatuses, changeQueuedMessage, publish, queuedMessage, markUrgent, parseEnvelope, sendMessage, type Cfg, type TransportEvent } from "../../lib/messaging.ts";
import { ATTACHMENT_MAX_BYTES, imageAttachment } from "../../lib/attachment.ts";
import { IMAGE_FILE, TEXT_FILE, attachmentOf, ensureAttachment, cachedAttachment, readAttachmentFile } from "../../lib/attachment-cache.ts";
import { openQuestions, parseQuestionText } from "../../lib/questions.ts";
import { approvalEnd, readReply } from "../../lib/operator.ts";
import { PR_TOOL } from "../../lib/pr-card.ts";
import { cleanName, downReason, listOwned, listSessions, readOwned, sessionPlace, setNextPermission, worktreeGone } from "../../lib/sessions/registry.ts";
import { sessionDetails } from "./session-details.ts";
import { checkoutOf } from "../../lib/git-checkout.ts";
import { canMove } from "../../lib/handoff.ts";
import { readState, statePath } from "../../lib/state.ts";
import { readReceipts } from "../../lib/receipts.ts";
import { controlSession } from "../../lib/sessions/control.ts";
import { interruptSession } from "../../lib/sessions/control.ts";
import { slashCommand } from "../../lib/slash.ts";
import { parseCommand, ownCommands } from "../lib/slash-commands.js";
import { startModes } from "../lib/start-mode.js";
import { APPROVAL_ID, CLAUDE_SWITCH_MODES, cleanQuestions, closeDeadCard, glanceable, parseChoice, replyDecision, terminalCardDead } from "../../lib/approvals.ts";
import { acpAgent, acpAgents } from "../../lib/acp-agents.ts";
import { START_HARNESSES, availableHarnesses, availablePlaces, childEnv, hostOnlyAgent, claudePermissionFor, noSandboxReason, noSandboxRefusal, openshellHarnesses, openshellRunner, projectRoot, checkPrompt, startSession } from "../../lib/sessions/launch.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { codeModeDefault } from "../../lib/code-mode.ts";
import { PLAIN_DIFF, REF_NAME_MAX, gitRunner, listBranches, listWorktrees, pickedWorktree, prHead } from "../../lib/sessions/git-refs.ts";
import { listModels } from "../../lib/models.ts";
import { createDiffCache, diffKey, readThreadDiff, readTurnDiff, turnRows, worktreeStamp } from "./thread-diff.ts";
import { readTurns, type TurnRecord, type TurnSnapshot } from "../../lib/turn-snapshots.ts";
import { createSessionCardWork } from "./session-card-work.ts";
import { onePass } from "../../lib/one-pass.ts";
import { firstPage, slimPatterns, slimRuns } from "./session-pages.ts";
import { LIMIT_TOOL, chooseLimit, limitEndMessage, skipLimit } from "../../lib/limit-alert.ts";
import { SANDBOX_CHANGE_TOOL, announceChangeDecision, applySandboxChange, denySandboxChange, sandboxCardSummary } from "../../lib/sandbox-proposal.ts";
import { limitEndNotice } from "../../lib/start-limit.ts";
import { closedProjectNames, readProjectsFile, removeProject, setProjectClosed } from "../../lib/catalog/projects.ts";
import { createTeam } from "../../lib/catalog/roster.ts";
import { deleteTeam, listTeams, teamTask } from "../../lib/catalog/teams.ts";
import { clearFields, modelFields, sessionHistory } from "../../lib/session-events.ts";
import { compactionFields } from "../../lib/compaction.ts";
import { checkTeamText, copyPattern, listPatterns, removableNames, removePattern, savePattern, saveTeamText, teamTemplates, teamTextOf } from "../../lib/catalog/patterns.ts";
import { authorModel, authorTeam, saveAuthoredTeam } from "../../lib/catalog/author.ts";
import { dispose, withoutDisposed } from "./dispose.ts";
import { requestTeamPermission } from "../../lib/team-permission.ts";
import { builderAssignment, recoverBuilder, stoppedBuilder } from "../../lib/builder.ts";
import { REVIEW_ACTIONS, STATUSES, TaskNotFoundError, openTasks } from "../../lib/tasks.ts";
import { priorityOf } from "../../lib/task-order.ts";
import { mentions, mentionedNames, mentionedTeams, startOnlyMentions, messageDestinations } from "../lib/message-routing.js";
import { taskTags } from "../lib/task-tags.js";
import { deployHold } from "./deploy-hold.ts";
import { onMain, shippedSinceCheckIn } from "./shipped.ts";
import { homeSinceField, homeSeenAction } from "./since.ts";
import { createMergedPrs } from "./merged-prs.ts";
import { createPostArchive } from "./thread-post-archive.ts";
import { createThreadClosing, type ClosingProject } from "./thread-closing.ts";
import { archiveIdleSweepEnabled } from "../../lib/archive-idle.ts";
import { closingSince } from "../../lib/closing-since.ts";
import { watchFile, watchedIn } from "./thread-watch.ts";
import { ourMetadata } from "../../lib/names.ts";
import { awaitingReviews, taskBoard } from "./task-board.ts";
import { advanceRun, listRuns, rolesByAddress, startRun, switchRunRole } from "../../lib/pattern-runs.ts";
import { formatTeamOrchestrator } from "../../lib/format.ts";
import { activityRows, groupSubagents, summarize, turnEnds, turnStarts } from "../lib/activity-rows.js";
import { childRuns } from "../lib/child-subagents.js";
import { fallbackName, quietCounts, sessionCounts, shownOnline, visibleWake, waitingOn } from "../lib/session-state.js";
import { markMoved } from "../lib/fleet-threads.ts";
import { threadFields } from "./thread-fields.ts";
import { attentionCount, waitingItems } from "../lib/attention.js";
import { hasLogin, loginFailure, loginNeed } from "../../lib/agent-login.ts";
import { createGateway, gatewayRefusal, resolveStartPlace, type Gateway } from "../../lib/sandbox-gateway.ts";
import { openshellCommand } from "../../lib/sandbox-driver.ts";
import { createHostedUi } from "./hosted.ts";
import { projectInfo, setProjectName } from "./project-info.ts";
import { createAuth, isOwnRequest, type Auth } from "./auth.ts";
import { createHub } from "./hub.ts";
import { createSearch } from "./search.ts";
import { attachmentOwner, chatEvents, createHistoryReader, type HistoryReader } from "./history-reader.ts";
import { maskCredentials, secretSeeds } from "../../lib/redact.ts";
import { sendToThread } from "../../lib/thread-channels.ts"; import { attemptAddresses, sessionRunNames } from "../../lib/comparison.ts"; import { changeFollowUp, noteFollowUp } from "../../lib/compare-follow-ups.ts";
import { readerCopy } from "../../lib/thread-listening.ts";
import { createPush, notice, type Notice } from "./push.ts";
import { createDispatcher } from "./dispatch.ts";
import { idleUnreachable } from "../../lib/deliver-push.ts";
import { runnerClient, runnerUp } from "../../runner/client.ts";
import { recoverSession, savedView } from "./recover.ts";
import { MAX_REQUEST_BYTES, runnerSocket } from "../../runner/control.ts";
import { CLAUDE_CLI_MODES, OPENSHELL_PERMISSION, PERMISSION_MODES, PERMISSION_TABLE, permissionSettings, runnerModeOfClaude } from "../../runner/contract.ts";
import { PERMISSION_DEFAULT_KEY, PERMISSION_ORDER, permissionDefaults, startPermission } from "../../lib/permission-default.ts";
import { factoryProjects, nextFactoryTick, readScheduleRuns, readSchedules } from "./schedules.ts";
import { pickRefusal } from "./start-pick.ts";
import { rankLessons, readProjectLessons } from "../../lib/lessons.ts";
import { ConcurrencyWriteError, concurrencyView, fallbacksView, mergeConcurrency, writeAutoMerge, writeHostStarts, writeConcurrency, writeFallbacks, writePreviews } from "../../lib/concurrency.ts";
import { quotedReply, splitQuotedReply, usableReplyId } from "../lib/reply-quote.js";
import { answerMessage, answerText, terminalMessages } from "../lib/operator-messages.js";
import { RESEND_KEY_HEADER } from "../lib/resend-key.ts";
import { A2UI_ACTIVITY, CLOSED_REQUEST, choiceAnswers, surfaceAnswer, surfaceOf } from "../lib/a2ui.js";
import { prAnswer, prSurfaceOf } from "../lib/a2ui-pr.js";
import { runTerminalUi } from "./run-terminal.ts";
import { previewsUi } from "./previews.ts";
import { CARD_TTL_MS, PREVIEW_ID, PREVIEW_TOOL, previewRequest, previewsEnabled, tailnetAddress } from "../../lib/previews.ts";
import { runInTerminalEnabled, runWaitingSessions } from "../../lib/run-terminal.ts";
import { projectThreads } from "./threads.ts";
import { newestSeen, seenFile, threadSeen } from "../../lib/thread-seen.ts";
import { THREAD_ID } from "../../lib/threads.ts";
import { SENT_FILE, isPicks, openPrs, prComments } from "./pr-comments.ts";
import { emptyProject, startableConfigs } from "./empty-project.ts";
// oxlint-disable-next-line typescript/no-explicit-any -- browser actions, bus events, session records and store rows are JSON
type Json = any;
type Push = ReturnType<typeof createPush>;
/** createUi's options; each injected function defaults to the real one, so tests swap any of them. */
export type UiOptions = {
  cfg?: Json; projects?: Json[]; allowedOrigin?: string; control?: typeof controlSession; interrupt?: typeof interruptSession;
  setMode?: typeof publishMode; env?: NodeJS.ProcessEnv; start?: typeof startSession;
  // Codex, Cursor and OpenCode agent starts go to the runner; the served UI turns it on.
  runnerStarts?: boolean; models?: typeof listModels; push?: Push | null;
  auth?: Auth | null; runner?: typeof runnerClient; hasDraft?: typeof terminalHasDraft; hosted?: boolean; gateway?: Gateway; landingCheckout?: string;
  runMergeReview?: typeof mergeReview; land?: typeof hostLand; prFlow?: typeof hostPrFlow; now?: () => number;
  /** The thread store client per project; tests and the UI fixture pass an in-memory one. */
  threadClient?: (cfg: Json) => Json;
  /** The configured projects as they are now; opening a repo watches the new one at once. */
  projectsNow?: () => Json[];
  /** The address previews bind; tests pass loopback. */
  previewAddress?: () => string | null;
};
/** The land-reviews run the snapshot reports. */
type Landing = { running: boolean; receipts: Receipt[]; error?: string; finished?: boolean };

export { mentionedNames, mentionedTeams, startOnlyMentions };

const INSTANCE = Symbol.for("temmo.ui");
const shared = globalThis as typeof globalThis & { [INSTANCE]?: Json };
// A move waits for the old session to land its work and the new one to open.
const HANDOFF_TIMEOUT_MS = 300_000;
const ACTIONS = ["history", "messages", "send", "reply", "nudge", "queue", "compact", "model", "wake", "afk", "alerts", "close", "reopen", "delete","approve", "a2ui", "start", "models", "dispose", "team", "interrupt", "end", "handoff", "check", "continue", "login", "command", "commands", "pattern", "decide", "move-task", "continue-builder", "recover-builder", "project-pause", "factory", "land-reviews", "land", "pr-land", "create-pr", "pr-comments", "review", "skip", "request-outcome", "approve-outcome", "accept-outcome", "shipped-seen", "home-seen", "thread", "clear-history", "search", "around"];
const HOSTED_ACTIONS = new Set(["history", "messages", "send", "reply", "afk", "approve", "a2ui", "skip"]);
const START_GAP_MS = 10_000;
const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REFRESH_MS = 10_000;
const PARENT = /^[a-z0-9-]{1,24}#[a-f0-9]{16}$/;
const STARTABLE_CACHE_MS = 60_000;
// How often an open page has the OpenShell gateway asked: rarely while it answers, soon again while it does not.
const GATEWAY_UP_MS = 30_000;
const GATEWAY_DOWN_MS = 5_000;
const ANSWER_MAX_CHARS = 2000;
const ONLINE_MS = 30 * 60_000;
const KEEPALIVE_MS = 25_000;
// Finished subagent runs the sidebar lists per session.
const FINISHED_RUNS = 10;
const PUSH_DELAY_MS = 25;
// The next flush waits this many times the last flush's cost, so snapshot building takes at most a fifth of the event loop.
const PUSH_COST_FACTOR = 4;
const MAX_MESSAGES = 100;
// Milestone posts the Recent progress view lists, newest first, across projects.
const MAX_PROGRESS = 50;
const SCHEDULE_NAME = /^[a-z0-9-]{1,40}$/;
// Characters of the replied message sent with a reply; the browser shows the first 80.
const QUOTE_MAX = 200;
const IMPORTANT = /^IMPORTANT, the agent waits for this answer: /;
const SKIPPED_PROGRESS = "Skipped by operator";
// The hub keeps the newest 500 events per topic; 3 MB of cached history covers 500 full 4 KB activity envelopes.
const ACTIVITY_TAIL_BYTES = 3 * 1024 * 1024;
const ACTIVITY_TEXT_MAX = 8192;
const ACTIVITY_NAME_MAX = 128;
const RECIPIENTS_MAX = 5000;
// Notify only for items this recent that still wait on the operator; older history was seen or has closed.
const NOTIFY_RECENT_MS = 15 * 60_000;
// A failed topic read waits this long, then twice as long each time, up to NOTIFY_RETRY_MS.
const NOTIFY_RETRY_MIN_MS = 1000;
const NOTIFY_RETRY_MS = 30_000;
const IMPORTANT_PREFIX = "IMPORTANT, the agent waits for this answer: ";
const PUSH_ACTIONS = ["key", "subscribe", "test"];
// A review diff is plain text in one response; past this it is a download, not a phone view.
const DIFF_MAX_BYTES = 4 * 1024 * 1024;
const REF_KINDS = ["branches", "worktrees"];
const PR_QUERY = /^#([1-9][0-9]{0,6})$/;
// A question or approval reply the UI sent for a signed-in user names them in its reply title.
const encoder = new TextEncoder();
const runFile = promisify(execFile);

// A channel copy's post id (lib/messaging.ts MESSAGE_ID).
const CHANNEL_POST_ID = /^[a-zA-Z0-9-]{1,64}$/;
const peerOf = (address: string) => String(address || "").split("#")[0];

// Operator AFK mode for every project's agents, by the signed-in user if any; throws when any project's publish fails.
export async function publishMode(cfgs: Json, mode: Json, by: string | undefined, scope?: string) {
  const failed = (await publishModeAll(cfgs, mode, { ...(by ? { by } : {}), ...(scope ? { scope } : {}) })).filter(r => !r.ok);
  if (failed.length) throw new Error(`Mode publish failed for ${failed.map(r => r.project).join(", ")}`);
}

// The operator's mode record across the given projects: their loaded events joined with what this machine recorded.
function modeRecord(projects: Json[]): ModeRecord {
  return latestMode(projects.flatMap(item => item.hub.events(item.topic)), projectRecord(projects.map(item => item.cfg))) ?? { ...DEFAULT_MODE };
}

const FILE_NAME = IMAGE_FILE;
const activityCache = new WeakMap();

const cleanText = (value: Json, max: number) => typeof value === "string" && value ? stripControl(value).slice(0, max) : undefined;

// One activity row per valid activity envelope; anything else on the topic is dropped. Cached per event object.
function activityItem(event: Json) {
  if (activityCache.has(event)) return activityCache.get(event).item;
  const record = readWireRecord(event.message);
  const original = record && record.v !== 1 ? record : null;
  const e = original ? projectEvent(original) : record;
  let item: Json = null;
  if (e?.kind === "activity" && isValidName(e.from) && typeof e.session === "string" && SESSION_LABEL.test(e.session) && ACTIVITY_TYPES.includes(e.type)) {
    item = { id: event.id, time: event.time, agent: e.from + "#" + e.session, harness: cleanText(e.harness, 10) || "other", type: e.type };
    for (const [key, max] of [["tool", ACTIVITY_NAME_MAX], ["callId", ACTIVITY_NAME_MAX], ["input", ACTIVITY_TEXT_MAX], ["output", ACTIVITY_TEXT_MAX]] as [string, number][]) {
      const value = cleanText(e[key], max);
      if (value) item[key] = value;
    }
    if (e.type === "prompt" && e.system === true) item.system = true;
    const compaction = e.compaction ? compactionFields(e.compaction) : null;
    if (compaction) item.compaction = compaction;
    if (e.clear) item.clear = clearFields(e.clear);
    const modelSwitch = e.modelSwitch ? modelFields(e.modelSwitch) : null;
    if (modelSwitch) item.modelSwitch = modelSwitch;
    const attachment = attachmentOf(event, { text: true });
    if (attachment) item.attachment = attachment;
    // A subagent's rows carry its run; the envelope's agent becomes subagent because agent already names the session.
    const run = cleanText(e.agent?.id, ACTIVITY_NAME_MAX);
    if (run) item.subagent = { id: run, type: cleanText(e.agent.type, ACTIVITY_NAME_MAX) || "" };
  }
  activityCache.set(event, { item, original });
  return item;
}

function activityFrame(source: Json) {
  const cached = activityCache.get(source);
  if (cached.frame) return cached.frame;
  const { item: row, original } = cached;
  const { id, time, agent, subagent, attachment, ...fields } = row;
  const [from, session] = agent.split("#");
  const runId = original?.runId ?? ourMetadata(original?.metadata)?.runId;
  const run = typeof runId === "string" && {
    type: original.type, runId, parentRunId: original.parentRunId, outcome: original.outcome, input: original.input,
  };
  const event = envelopeToEvent({
    v: 1, kind: "activity", from, session, ts: time * 1000, ...fields,
    ...(subagent ? { agent: subagent } : {}),
  }, { id: original?.type === EventType.TOOL_CALL_RESULT ? original.messageId : id, run });
  cached.frame = { ...event, metadata: { ...event.metadata, temmoUi: { id, time, attachment } } };
  return cached.frame;
}

// One chat entry per bus event; status and alert envelopes are skipped.
// Decoded once per bus event: the thread feed decodes the project topic once per thread session, and every view re-reads it.
const entryCache = new WeakMap<object, Json>();

function entry(event: Json): Json {
  if (!event || typeof event !== "object") return decodeEntry(event);
  if (!entryCache.has(event)) entryCache.set(event, Object.freeze(decodeEntry(event)));
  return entryCache.get(event);
}

function decodeEntry(event: Json): Json {
  const item = baseEntry(event);
  const attachment = item && attachmentOf(event);
  return attachment ? { ...item, attachment } : item;
}

function baseEntry(event: Json): Json {
  const { message, id, time } = event;
  const envelope = parseEnvelope(message);
  if (!envelope || envelope.kind === "question") {
    const question = parseQuestionText(envelope || message);
    if (question) return { id, time, kind: "Question", sender: question.sender, from: question.sender, body: question.body, question: question.id };
  }
  if (envelope) {
    if (envelope.kind === "approval" || envelope.kind === "approval-view") return approvalEntry(event, envelope);
    if (envelope.kind !== "msg" || typeof envelope.body !== "string") return null;
    // System messages can use the operator address for reply routing.
    const system = envelope.system === true;
    const sender = system ? "system" : envelope.session ? `${envelope.from}#${envelope.session}` : envelope.from;
    const to = envelope.toSession ? `${envelope.to}#${envelope.toSession}` : envelope.to;
    const by = !system && envelope.from === "operator" && isGithubLogin(envelope.by) ? { by: envelope.by } : {};
    // A reply to a message names it as replyOf; replyTo stays the answer link to a question.
    return { id, time, kind: "Message", sender, from: sender, to, body: envelope.body, thread: envelope.operatorThread === true, ...(typeof envelope.channel === "string" && CHANNEL_POST_ID.test(envelope.channel) ? { channelOf: envelope.channel } : {}), ...(system ? { system: true } : {}), ...(envelope.urgent === true ? { urgent: true } : {}), ...(envelope.startOnly === true ? { startOnly: true } : {}), ...(typeof envelope.replyTo === "string" && envelope.replyTo ? { replyOf: envelope.replyTo } : {}), ...(typeof envelope.mentionedIn === "string" ? { mentionedIn: envelope.mentionedIn } : {}), ...by };
  }
  const reply = readReply(event);
  const by = replyBy(event);
  if (reply && !reply.skipped) return { id, time, kind: "Reply", sender: "ntfy", from: "ntfy", body: reply.answer, question: reply.id, ...(by ? { by } : {}) };
  return { id, time, kind: "Message", sender: "ntfy", from: "ntfy", body: message };
}

// A permission request or AskUserQuestion choice a hook is waiting on; its state comes from replies and its end envelope.
function approvalEntry({ id, time }: { id: string; time: number }, e: Json): Json {
  if (!isValidName(e.from) || !APPROVAL_ID.test(e.id) || (e.session !== undefined && !SESSION_LABEL.test(e.session))) return null;
  const sender = e.session ? `${e.from}#${e.session}` : e.from;
  // A create-PR request is approval-shaped on the wire but is not a permission ask: the tap runs host-side (openPrRequest).
  if (e.tool === PR_TOOL && e.questions === undefined) {
    const note = cleanText(e.summary, 300) || "";
    return { id, time, kind: "CreatePr", sender, from: sender, body: note, createPr: { id: e.id, harness: cleanText(e.harness, 10) || "other", note } };
  }
  // A sandbox change card shows the summary derived from the change the tap applies, never the agent's own summary text.
  if (e.tool === SANDBOX_CHANGE_TOOL) {
    const summary = e.kind === "approval" && e.questions === undefined ? sandboxCardSummary(e.change, e.reason) : null;
    if (!summary) return null;
    e = { ...e, summary };
  }
  // A preview card shows the port the tap opens, and lapses by the bus's clock whatever expiry the agent wrote.
  if (e.tool === PREVIEW_TOOL) {
    const request = previewRequest(e.port, e.reason);
    if (e.kind !== "approval" || e.questions !== undefined || !e.session || request.error !== undefined) return null;
    e = { ...e, summary: `Port ${request.port} | ${request.reason}`, expiresAt: time * 1000 + CARD_TTL_MS };
  }
  const questions = e.questions === undefined ? undefined : cleanQuestions(e.questions);
  if (questions === null) return null;
  // A signed-approval card (lib/approval-request.ts): the UI hashes and summarises the exact input itself, never trusting the agent's summary.
  if (e.signed !== undefined) {
    const input = e.signed?.input;
    if (questions || e.kind !== "approval" || !e.session || typeof e.tool !== "string" || cleanText(e.tool, ACTIVITY_NAME_MAX) !== e.tool
      || !input || typeof input !== "object" || Array.isArray(input)) return null;
    e = { ...e, summary: signedSummary(e.reason, input), signedFor: { session: e.session, inputHash: approvalInputHash(e.tool, input) } };
  }
  const approval = {
    id: e.id, harness: cleanText(e.harness, 10) || "other", tool: cleanText(e.tool, ACTIVITY_NAME_MAX) || "tool",
    summary: cleanText(e.summary, 300) || "", expiresAt: Number.isSafeInteger(e.expiresAt) ? e.expiresAt : 0,
    ...(questions ? { questions } : {}), ...(e.kind === "approval-view" ? { terminal: true, ...(e.waits === true ? { waits: true } : {}) } : {}), ...(e.owned === true ? { owned: true } : {}),
    ...(typeof e.switchTo === "string" && CLAUDE_SWITCH_MODES.has(e.switchTo) ? { switchTo: e.switchTo } : {}), ...(e.kind === "approval" && e.glance === true && !e.switchTo && !e.signedFor && glanceable(e.tool, { command: e.summary }) ? { glance: true } : {}),
    ...(e.signedFor ? { signed: e.signedFor } : {}),
  };
  return { id, time, kind: "Approval", sender, from: sender, body: approval.summary, approval };
}

// The id an approval or question event opens, or a reply or end closes; null for any other event. Cached per event.
const promptIdCache = new WeakMap<object, string | null>();
const closerIdCache = new WeakMap<object, string | null>();
function promptId(event: Json): string | null {
  if (!promptIdCache.has(event)) {
    const item = entry(event);
    promptIdCache.set(event, item?.kind === "Approval" ? item.approval.id : item?.kind === "Question" && item.question ? item.question : null);
  }
  return promptIdCache.get(event) as string | null;
}
function closerId(event: Json): string | null {
  if (!closerIdCache.has(event)) {
    const match = readReply(event);
    const e = match && !match.skipped ? null : parseEnvelope(event.message);
    closerIdCache.set(event, match && !match.skipped ? match.id : e?.kind === "approval-end" && typeof e.id === "string" ? e.id : null);
  }
  return closerIdCache.get(event) as string | null;
}

/**
 * The hub's hold for a project channel: approvals and questions that no reply or end closed stay readable past the event
 * window, so an open decision is never dropped for its age or for how much was posted after it.
 */
export function holdOpenPrompts(candidates: Json[], later: Json[]): Json[] {
  const closed = new Set<string>();
  for (const event of [...candidates, ...later]) {
    const id = closerId(event);
    if (id) closed.add(id);
  }
  return candidates.filter(event => {
    const id = promptId(event);
    return id !== null && !closed.has(id);
  });
}

// The base, branch and worktreePath a start names; empty values count as unnamed.
function pickOf(given: Json) {
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined && value !== null && value !== ""));
}

function reject(status: Json, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function json(status: Json, value: Json) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

function sentStream(confirmed: Json, complete: Json) {
  const encoder = new TextEncoder();
  const line = (value: Json) => encoder.encode(JSON.stringify(value) + "\n");
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(line(confirmed));
      void complete().then((result: Json) => {
        if (canceled) return;
        controller.enqueue(line(result));
        controller.close();
      });
    },
    cancel() { canceled = true; },
  });
  return new Response(body, {
    status: 201,
    headers: { "Content-Type": SEND_CONFIRMATION, "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}

const BUS_ERROR_CODES = new Map([
  ["ECONNREFUSED", "bus connection refused"], ["ECONNRESET", "bus connection reset"], ["ENOTFOUND", "bus host not found"],
  ["EAI_AGAIN", "bus host not found"], ["ETIMEDOUT", "bus request timed out"], ["EHOSTUNREACH", "bus host unreachable"], ["UND_ERR_SOCKET", "bus connection closed"],
]);

// A short reason built only from error codes, statuses and names, never from free-form messages.
function failureReason(err: Json) {
  const causes = [err, err?.cause, ...(Array.isArray(err?.cause?.errors) ? err.cause.errors : [])].filter(Boolean);
  const code = causes.map((item: Json) => item.code).find((item: unknown) => typeof item === "string" && BUS_ERROR_CODES.has(item));
  if (code) return BUS_ERROR_CODES.get(code);
  if (causes.some((item: Json) => item.name === "TimeoutError" || item.name === "AbortError")) return "bus request timed out";
  if (Number.isInteger(err?.ntfyStatus)) return `bus answered HTTP ${err.ntfyStatus}`;
  return /^[A-Za-z]{1,40}$/.test(err?.name) ? `unexpected ${err.name}` : "unexpected error";
}

function failure(err: Json, route: string) {
  const status = err.status || ([401, 403].includes(err.ntfyStatus) ? 403 : err.ntfyStatus === 429 ? 429 : 502);
  if (!err.status) {
    const cause = err?.cause ? [err.cause.name, err.cause.code, err.cause.message].filter(Boolean).join(" ") : "none";
    const frame = [err, err?.cause].flatMap((item: Json) => String(item?.stack ?? "").split("\n")).find(line => line.trim().startsWith("at "))?.trim() ?? "unknown";
    console.error(maskCredentials(`temmo-ui: ${route} failed (${status}): ${err?.name}: ${err?.message}; cause: ${cause}; ${frame}`));
  }
  const message = err.status ? err.message : status === 403 ? "The bus token cannot access that channel"
    : status === 429 ? "The messaging service is rate limiting requests; try again shortly" : `Messaging service unavailable: ${failureReason(err)}`;
  return { status, message };
}

async function readBody(request: Request, limit: number) {
  if (!request.body) reject(400, "Expected a request body");
  const chunks = [];
  let size = 0;
  for await (const part of request.body as ReadableStream<Uint8Array>) {
    size += part.length;
    if (size > limit) reject(413, "Message too large");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

function jsonPayload(text: Json) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  reject(400, "Expected a JSON object");
}

async function payload(request: Request) {
  if (!request.body) reject(400, "Expected a JSON object");
  return jsonPayload((await readBody(request, MAX_REQUEST_BYTES)).toString());
}

async function imagePayload(request: Request) {
  const bytes = await readBody(request, ATTACHMENT_MAX_BYTES + MAX_REQUEST_BYTES);
  let form: FormData;
  try { form = await new Response(bytes, { headers: { "content-type": String(request.headers.get("content-type")) } }).formData(); }
  catch { reject(400, "Invalid image upload"); }
  const metadata = form.get("message");
  const file = form.get("image");
  if (form.getAll("message").length !== 1 || typeof metadata !== "string" || Buffer.byteLength(metadata) > MAX_REQUEST_BYTES
      || form.getAll("image").length !== 1 || !(file instanceof File)) reject(400, "Expected one image and its message");
  if (file.size > ATTACHMENT_MAX_BYTES) reject(413, "Image is over 15 MB");
  const input = jsonPayload(metadata);
  try { return { input, attachment: imageAttachment(file.name, Buffer.from(await file.arrayBuffer())) }; }
  catch (error: Json) { reject(400, error.message); }
}

// The clear marker's key: the project chat has no session.
const chatKey = (project: string, session: string) => JSON.stringify([project, session]);

function recipient(cfg: Json, target: Json, exact = false) {
  if (typeof target !== "string") reject(400, "Select a recipient");
  const [role, session, ...extra] = target.split("#");
  if (target === "all" && !exact) return role;
  if (!isValidName(role) || role === "all" || extra.length ||
      ((session !== undefined || exact) && (typeof session !== "string" || !SESSION_LABEL.test(session))) ||
      (cfg.peers.length && !cfg.peers.includes(role))) reject(400, "Invalid recipient");
  return role;
}

// CSRF guard for state-changing requests: the browser must send the UI's own origin.
export function assertSameOrigin(request: Request, allowedOrigin: string) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const host = request.headers.get("host") || new URL(request.url).host;
  const local = /^127\.0\.0\.1(:\d+)?$/.test(host);
  const fromUi = (allowedOrigin && origin === allowedOrigin) || (local && origin === "http://" + host);
  if ((site && site !== "same-origin") || !fromUi) reject(403, "Same-origin request required");
}

// The project's task backend, or null when its projects.json "tasks" setting names none.
function tasksOf(name: Json, env: NodeJS.ProcessEnv) {
  try { return openTasks(name, env); } catch { return null; }
}

/**
 * Compacts through the runner when it owns the session: its adapters run the harness's own trigger (Claude /compact,
 * Codex thread/compact/start, OpenCode session.compact). Resolves null when the runner does not own the address, so the
 * caller falls back to lib/sessions/control.ts (a terminal session, or a session outside the runner). `runner` is the
 * runnerClient factory, injected in tests.
 */
async function runnerCompact(address: string, runner: Json, env: NodeJS.ProcessEnv) {
  const r = await runner({ socket: runnerSocket(env) }).compact(address).catch(() => null);
  if (!r || ![200, 409].includes(r.status) || !r.body) return null;
  return r.status === 200 ? r.body : { status: "failed", detail: r.body.error || "The runner refused the compaction" };
}

// The status events that keep a session online: a turn started or an AFK hold, reported within ONLINE_MS.
function statusOnline(state: Json) {
  return Boolean(state) && (state.event === "start" || state.event === "hold") && Date.now() - (Date.parse(state.ts) || 0) < ONLINE_MS;
}

// The runner's owned record for a session address, or null when the runner does not own that session.
function ownedRecord(cfg: Json, address: Json): Json {
  const owned: Json = readOwned(cfg, String(address).split("#")[1] ?? "");
  return owned?.address === address ? owned : null;
}

// An open runner-owned permission request with its session's mode, place and address, so the card can offer /mode.
function withModeControl(cfg: Json, address: Json, approval: Json): Json {
  if (!approval.owned || approval.questions || approval.state !== "pending") return approval;
  const owned = ownedRecord(cfg, address);
  if (!owned || owned.status === "ended" || typeof owned.permissionMode !== "string") return approval;
  return { ...approval, modeControl: { address, current: owned.permissionMode, place: typeof owned.place === "string" ? owned.place : "folder" } };
}

const IDLE_UNREAD = "Unread: the session is idle and takes no live push; it reads this at its next terminal turn";

// True when the runner holds this session (starting, running or idle-waiting); the runner delivers its messages itself.
function runnerHeld(cfg: Json, target: Json) {
  const owned = ownedRecord(cfg, target);
  return Boolean(owned) && owned.status !== "ended";
}

// A reply whose id the server cannot accept goes out as plain text quoting the original's first and last words.
function replyQuote(replyTo: string, body: Json, quote: Json) {
  if (usableReplyId(replyTo)) return { replyTo };
  return { quoted: true, body: quotedReply(body, originalOf(quote)) };
}

// The reply composer's copy of the original, {sender, body}; the server sends it as text, never as a link.
function originalOf(quote: Json) {
  const source = quote && typeof quote === "object" && !Array.isArray(quote) ? quote : null;
  if (!source) return {};
  return { sender: typeof source.sender === "string" ? source.sender : "", body: typeof source.body === "string" ? source.body : "" };
}

/** The runner modes a harness can run at this place (runner/contract.ts PERMISSION_TABLE less place-bound modes). */
function hostModes(harness: string, place: string, env: NodeJS.ProcessEnv): string[] {
  return PERMISSION_MODES.filter((mode) => !permissionSettings(harness, mode, place, env).error);
}

/** The mode a configured ACP agent's start names at this place: the configured default, else supervised, else its only mode; or why it has none. */
function agentStartMode(project: string, harness: string, place: string, env: NodeJS.ProcessEnv): { mode: string; error?: undefined } | { error: string; mode?: undefined } {
  const allowed = hostModes(harness, place, env);
  const got = startPermission({ project, allowed, place, env });
  if (got && "error" in got) return { error: got.error };
  if (got) return { mode: got.mode };
  if (allowed.includes("supervised")) return { mode: "supervised" };
  if (allowed.length) return { mode: allowed[0] };
  return { error: permissionSettings(harness, "full-access", place, env).error ?? `${harness} has no permission mode here` };
}

/** The Claude --permission-mode name of a runner mode (CLAUDE_CLI_MODES reversed). */
const claudeNameOf = (mode: string) => Object.entries(CLAUDE_CLI_MODES).find(([, runnerMode]) => runnerMode === mode)?.[0];

/**
 * What a host (folder or worktree) operator start of each harness takes when the composer names no mode: mode is null
 * when Claude's claudePermissionMode names no runner mode (inherit, auto-afk, dontAsk, plan); source says which setting won.
 */
function permissionView(project: string, env: NodeJS.ProcessEnv) {
  const set = permissionDefaults(project, env);
  const claudeSetting = autoDefaults(env)?.claudePermissionMode;
  const harnesses = Object.fromEntries([...Object.keys(PERMISSION_TABLE), ...acpAgents(env).map((agent) => agent.name)].map((harness) => {
    const modes = hostModes(harness, "folder", env);
    const got = set.problems.length ? null : startPermission({ project, allowed: modes, env });
    if (got && "mode" in got) return [harness, { modes, mode: got.mode, requested: got.requested, source: got.source }];
    // An ACP agent marked as not asking has no supervised mode: its fallback is the first mode it does have.
    if (harness !== "claude") return [harness, { modes, mode: modes.includes("supervised") ? "supervised" : modes[0] ?? "supervised", source: "fallback" }];
    const claude = claudePermissionSetting(env);
    const mode = claude.mode ? runnerModeOfClaude(claude.mode) : null;
    return [harness, { modes, mode, ...(mode ? {} : { claude: claude.mode ?? null }), source: claudeSetting === undefined ? "fallback" : "claudePermissionMode" }];
  }));
  return { project, key: PERMISSION_DEFAULT_KEY, order: PERMISSION_ORDER, global: set.global, value: set.project, problems: set.problems, harnesses };
}

export function createUi({ cfg, projects: configured = cfg ? [cfg] : [], allowedOrigin = "", control = controlSession, interrupt = interruptSession, setMode = publishMode, env = process.env, start: launch = startSession, runnerStarts = false, models = listModels, push: notifier = null, auth = null, runner = runnerClient, hasDraft = terminalHasDraft, hosted = false, gateway: givenGateway, landingCheckout = HOST_CHECKOUT, runMergeReview = mergeReview, land = hostLand, prFlow = hostPrFlow, now = Date.now, threadClient: threadClientOf, projectsNow, previewAddress = tailnetAddress }: UiOptions) {
  const configs = startableConfigs(configured);
  if (allowedOrigin && (!allowedOrigin.startsWith("https://") || new URL(allowedOrigin).origin !== allowedOrigin)) {
    throw new Error("TEMMO_UI_ORIGIN must be a single HTTPS origin without a trailing slash");
  }
  const clients = new Set<Json>();
  const hubs = new Map();
  // One message index per hub, over that hub's history.
  const searches = new Map<Json, ReturnType<typeof createSearch>>();
  const readers = new Map<Json, HistoryReader>();
  const known = new Set();
  // Projects deleted in this process; they stay hidden until the next start.
  const removed = new Set();
  // Closed or deleted projects: hidden from the UI and silent in notifications.
  const hiddenProjects = () => new Set([...closedProjectNames(env), ...removed]);
  const projects = new Map();
  let pushTimer: NodeJS.Timeout | null = null;
  let workTimer: NodeJS.Timeout | null = null;
  // Milliseconds the last flush took; a busy bus then cannot keep the event loop building snapshots.
  let pushCost = 0;
  let lastStartAt = 0;
  let closed = false;
  const gateway: Gateway = givenGateway ?? createGateway({ env: childEnv(env), bin: openshellCommand(env) });
  let usageRefresh = false;
  let landing: Landing = { running: false, receipts: [] };
  // Reviews whose PR this server opened; they stay in review, so without this the button would offer them again.
  const openedReviews = new Set<string>();

  const start = launch === startSession ? startSession : async (cfg: Json, options: Json) =>
    isProjectPaused(cfg) ? { status: "failed", detail: PROJECT_PAUSED } : launch(cfg, options);

  function broadcast() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const started = Date.now();
      // Clients on the same view share one snapshot per flush: building it is the server's costliest step.
      const views = new Map<string, ReturnType<typeof snapshot>>();
      onePass(() => { for (const client of clients) if (client.ready) push(client, views); });
      pushCost = Date.now() - started;
    }, Math.max(PUSH_DELAY_MS, pushCost * PUSH_COST_FACTOR));
    pushTimer.unref?.();
  }
  const cardWork = createSessionCardWork({ env, broadcast });
  const mergedPrs = createMergedPrs({ broadcast });
  const postArchive = createPostArchive(() => projects.values());
  // The same switch as the daily quiet sweep.
  const threadClosing = createThreadClosing({ enabled: () => archiveIdleSweepEnabled(env), since: () => closingSince(env), projects: closingProjects });
  const updatesHold = hosted ? null : deployHold(env);
  const runTerminal = runTerminalUi({ env, hosted, broadcast, notify: (project, request) => notifier && buzzes(readAlertLevel(env), "question")
    && notifier.notify(project + ":" + request.id, notice({ project, kind: "approval", id: request.id, sender: request.session, tool: "run in terminal", text: request.reason, important: true })).catch(() => {}) });

  const previews = previewsUi({ env, hosted, now, broadcast, uiOrigin: allowedOrigin, address: previewAddress, hidden: () => hiddenProjects() as Set<string>,
    projects: () => [...projects.values()].map(project => project.cfg) });

  // Adds a project once; a hub new to this instance gets its listener, and push keeps its topics open.
  function addProject(item: Json) {
    if (projects.has(item.project) || closed) return false;
    item = { resendMs: RESEND_MS, ...item };
    // Projects on the same bus URL and token share one hub, hence one streaming subscription.
    const key = JSON.stringify([item.url, item.token]);
    if (!hubs.has(key)) {
      const hub = createHub(item, { keep: name => known.has(name),
        holdOf: name => [...projects.values()].some(project => project.topic === name) ? holdOpenPrompts : undefined });
      hubs.set(key, hub);
      readers.set(hub, createHistoryReader(item));
      searches.set(hub, createSearch(item, secretSeeds(env, [autoDefaults(env)?.tokenFile], [item.token, item.operatorToken])));
      hub.listen((name, events) => {
        for (const project of projects.values()) {
          if (project.hub !== hub) continue;
          if (name === project.status) latestStatuses(events, project.statuses);
          if (name === project.receipts) readReceipts(events, project.reads);
          // A first prompt names its thread before any set_identity (docs/threads.md "Naming").
          if (name === project.activity && events.some((event: Json) => activityItem(event)?.type === "prompt")) project.threads?.sync();
          if (notifier) notifyActions(project, name, events);
        }
        broadcast();
      });
    }
    const registry = join(item.stateDir, item.project, "registry");
    mkdirSync(registry, { recursive: true, mode: 0o700 });
    // A registry change may be a new session: it gets a thread at the next sync (docs/threads.md).
    let named: Json = null;
    // First prompts name a thread until its lead sets an activity line (docs/threads.md "Naming").
    const threads = hosted ? null : projectThreads(item, { env, broadcast, prompts: () => named ? firstPrompts(named) : new Map(), ...(threadClientOf ? { client: threadClientOf(item) } : {}), seen: threadSeen(seenFile(item.stateDir, item.project)) });
    const watcher = watch(registry, () => { threads?.sync(); broadcast(); });
    watcher.unref();
    // A run file write (a start, a handoff, a finish) reaches an open run view in the next snapshot.
    const runs = join(item.stateDir, "runner", "pattern-runs", item.project);
    mkdirSync(runs, { recursive: true, mode: 0o700 });
    const runWatcher = watch(runs, () => broadcast());
    runWatcher.unref();
    threads?.sync();
    // Task edits from the CLI or an agent reach open streams through the backend's watch.
    const tasks = hosted ? null : tasksOf(item.project, env);
    const unwatchTasks = tasks ? tasks.watch(broadcast) : () => {};
    runTerminal.watch(item);
    previews.recover(item);
    const project = {
      cfg: item, hub: hubs.get(key), watcher, runWatcher, tasks, unwatchTasks, threads,
      operator: { ...item, peer: "operator", session: "" },
      topic: broadcastTopic(item.project), status: statusTopic(item.project), activity: activityTopic(item.project),
      receipts: receiptsTopic(item.project),
      inboxes: new Map(item.peers.map((peer: Json) => [peer, inboxTopic(item.project, peer)])),
      wakes: new Map(), statuses: new Map(), reads: new Map(), recipients: new Map(),
    };
    for (const name of [project.topic, project.status, project.activity, project.receipts, ...project.inboxes.values()]) known.add(name);
    projects.set(item.project, project);
    named = project;
    // Archive incoming events even while every browser tab is closed.
    const open = (name: Json, wait = NOTIFY_RETRY_MIN_MS) => project.hub.open(name, name === project.activity ? { tailBytes: ACTIVITY_TAIL_BYTES } : undefined).catch(() => {
      if (!closed) setTimeout(() => open(name, Math.min(wait * 2, NOTIFY_RETRY_MS)), wait).unref?.();
    });
    for (const name of [project.topic, project.status, project.activity, project.receipts, ...project.inboxes.values()]) open(name);
    broadcast();
    return true;
  }
  for (const item of configs) addProject(item);

  // A card for a prompt already open in the terminal; the phone answers it only while the operator is away and its hook still waits.
  function inTerminal(approval: Json, mode: string) {
    return approval.terminal === true && !(approval.waits && mode !== "off");
  }

  // New approvals, choice cards, questions, and direct messages to the operator become one push each. Prompts
  // open in a terminal go out through tendTerminalPrompts instead.
  function notifyActions(project: Json, topic: Json, added: Json) {
    const name = project.cfg.project;
    if (hiddenProjects().has(name)) return;
    const fresh = added.filter((event: Json) => Date.now() - event.time * 1000 < NOTIFY_RECENT_MS);
    // The phone alert level decides which pushes go out; the message itself stays in the chat.
    const send = (id: Json, fields: Json) => {
      if (!buzzes(readAlertLevel(env), fields.kind === "message" ? "direct" : "question")) return;
      (notifier as Push).notify(name + ":" + id, notice({ project: name, id, run: sessionRunNames(project.cfg).get(fields.sender), ...fields })).catch(() => {});
    };
    if (topic === project.topic) {
      const { ends, replies } = outcomes(project.hub.events(topic));
      for (const event of fresh) {
        const item = baseEntry(event);
        if (item?.kind === "Approval") {
          const { id, harness, tool, summary, questions, expiresAt, terminal } = item.approval;
          if (terminal || ends.has(id) || replies.has(id) || (expiresAt && expiresAt < Date.now())) continue;
          send(id, questions ? { kind: "choice", sender: item.sender, harness, text: questions[0].question, important: true }
            : { kind: "approval", sender: item.sender, harness, tool, text: summary, important: true, decide: item.approval.glance === true });
        } else if (item?.kind === "CreatePr" && !ends.has(item.createPr.id)) {
          send(item.createPr.id, { kind: "approval", sender: item.sender, harness: item.createPr.harness, tool: "create_pr", text: item.createPr.note || "Open a pull request", important: true });
        } else if (item?.kind === "Question" && !replies.has(item.question) && !ends.has(item.question)) {
          const important = item.body.startsWith(IMPORTANT_PREFIX);
          send(item.question, { kind: "question", sender: item.sender, text: important ? item.body.slice(IMPORTANT_PREFIX.length) : item.body, important });
        }
      }
    } else if ([...project.inboxes.values()].includes(topic)) {
      for (const event of fresh) {
        const item = baseEntry(event);
        // A system message is temmo's own machinery, not the operator's words, so it sends no phone push.
        if (item?.kind === "Message" && item.to === "operator" && item.thread && item.from !== "operator" && !item.system) send(event.id, { kind: "message", sender: item.from, text: item.body });
      }
    }
  }

  const pushedTerminal = new Set<string>();
  const endedTerminal = new Set<string>();
  const closingTerminal = new Set<string>();

  // The config of the session that sent an entry, for its state files on this machine; null for any other sender.
  function senderConfig(project: Json, sender: string): Json {
    if (!PARENT.test(sender)) return null;
    const [peer, session] = sender.split("#");
    return { ...project.cfg, peer, session };
  }

  // Whether the process behind a terminal card has died, as far as this machine can tell.
  function promptDied(project: Json, { sender, approval }: Json) {
    const cfg = approval.terminal && senderConfig(project, sender);
    return Boolean(cfg) && terminalCardDead(cfg, approval.id);
  }

  // Each prompt still open in a terminal: closed when its process died, else one push while the operator is away, however
  // old it is. Read on the tick, not per event: a reconnected stream replays a card before the end that closed it.
  function tendTerminalPrompts(mode: string) {
    const pushes = notifier && mode !== "off" && buzzes(readAlertLevel(env), "question");
    for (const project of projects.values()) {
      const { cfg, hub, topic } = project;
      const events = [...hub.held(topic), ...hub.events(topic)];
      const cards = events.map(entry).filter((item: Json) => item?.approval?.terminal && !endedTerminal.has(item.approval.id) && !(item.approval.expiresAt < Date.now()));
      if (!cards.length) continue;
      const { ends, replies } = outcomes(events);
      const hidden = hiddenProjects().has(cfg.project);
      for (const item of cards) {
        const { sender, approval } = item;
        const { id, harness, tool, summary, questions } = approval;
        if (ends.has(id)) { endedTerminal.add(id); continue; }
        if (promptDied(project, item)) {
          if (closingTerminal.has(id)) continue;
          closingTerminal.add(id);
          closeDeadCard(senderConfig(project, sender), id, publish, hub.record).catch(() => {}).finally(() => closingTerminal.delete(id));
          continue;
        }
        if (!pushes || hidden || replies.has(id) || pushedTerminal.has(id)) continue;
        pushedTerminal.add(id);
        const text = questions ? questions[0].question : summary;
        const fields = inTerminal(approval, mode) ? { kind: "terminal", text: questions ? text : `${tool}: ${text}` } : { kind: questions ? "choice" : "approval", tool, text };
        notifier.notify(cfg.project + ":" + id, notice({ project: cfg.project, id, sender, run: sessionRunNames(cfg).get(sender), harness, important: true, ...fields })).catch(() => {});
      }
    }
  }

  function projectFor(name: Json) {
    if (name === undefined || name === null || name === "") return projects.values().next().value ?? emptyProject(env);
    if (!projects.has(name)) reject(hosted ? 404 : 400, "Unknown project");
    return projects.get(name);
  }

  // @pattern in any chat starts a run of the saved pattern with the text after the tag as its task.
  async function routePatternMentions(project: Json, body: Json, target: Json) {
    const { cfg } = project;
    const patterns = listPatterns(cfg, env);
    const notes = [];
    for (const name of mentionedTeams(body, Object.keys(patterns).filter((item) => !patterns[item].legacy))) {
      const task = teamTask(body, name);
      const started = await startRun(cfg, name, task, env, { start, models: await models(cfg.stateDir, env, { peers: cfg.peers }) }).catch((error) => ({ status: "failed", detail: error.message }));
      notes.push(`@${name} run ${started.id ?? ""} ${started.status}${started.detail ? ": " + started.detail : ""}`);
      if (started.status === "failed") await refuseStart(project, target, "@" + name, started.detail);
    }
    return notes;
  }

  async function routeTeamMentions(project: Json, body: Json, target: Json, by: string | undefined, thread?: Json) {
    const { cfg, operator } = project;
    const teams = listTeams(cfg, env);
    const notes = [];
    for (const name of mentionedTeams(body, Object.keys(teams))) {
      const members = teams[name];
      if (!members?.length) { notes.push(`@${name} unknown team`); continue; }
      const task = teamTask(body, name);
      const orch = formatTeamOrchestrator(name, members, task);
      const mentionedIn = target === "all" ? "all" : target;
      if (target === "all") {
        if (!startable(project).includes("claude")) {
          notes.push(`@${name} claude not available here`);
          await refuseStart(project, target, "@" + name, "claude is not available here");
        } else notes.push(`@${name}${await startFor(cfg, orch, { harness: "claude", system: true }, { project, target, tag: "@" + name }, thread)}`);
        continue;
      }
      if (target.includes("#")) {
        await sendMessage(operator, target, orch, { operatorThread: true, mentionedIn, forTeam: name, ...(by ? { by } : {}) });
        notes.push(`@${name} orchestrator notified`);
      } else notes.push(`@${name} needs a session or project chat`);
    }
    return notes;
  }

  // An @session gets the post in its direct chat; an @harness reaches its running sessions, or starts one with the post as prompt.
  // A thread id means the post came from a thread's composer: a started session joins that thread instead of opening a new one.
  async function routeMentions(project: Json, body: Json, target: Json, by: string | undefined, sentTo: Json, attachment: Json, broadcastId?: string, thread?: Json) {
    const { cfg, operator } = project;
    const teamNames = [...Object.keys(listTeams(cfg, env)), ...Object.keys(listPatterns(cfg, env))];
    const sessions = listSessions(cfg);
    // mentionOf names the broadcast, so a session that reads both takes the post once.
    const direct = (to: Json, forSubagent?: Json) => sendMessage(operator, to, body, { operatorThread: true, mentionedIn: target, attachment, ...(broadcastId ? { mentionOf: broadcastId } : {}), ...(by ? { by } : {}), ...(forSubagent ? { forSubagent } : {}) });
    const notes = attachment
      ? mentionedTeams(body, teamNames).map(name => "@" + name + " needs a text-only message to start")
      : [...(await routeTeamMentions(project, body, target, by, thread)), ...(await routePatternMentions(project, body, target))];
    for (const name of mentionedNames(body, cfg.peers, teamNames)) {
      if (name === target) continue;
      if (name.includes(":")) {
        if (attachment) { notes.push("@" + name + " needs a text-only message to start"); continue; }
        const [harness, model] = [name.slice(0, name.indexOf(":")), name.slice(name.indexOf(":") + 1)];
        if (!startable(project).includes(harness)) {
          notes.push("@" + name + " not available here");
          await refuseStart(project, target, "@" + name, `${harness} is not available here`);
        } else if (!(await models(cfg.stateDir, env, { peers: cfg.peers }) as Record<string, string[]>)[harness]?.includes(model)) {
          notes.push("@" + name + " unknown model");
          await refuseStart(project, target, "@" + name, `${harness} lists no model named ${model}`);
        } else notes.push("@" + name + await startFor(cfg, body, { harness, model }, { project, target, tag: "@" + name }, thread));
        continue;
      }
      if (name.includes("#")) {
        // @session/run goes to the session that owns the subagent run.
        const [address, run] = name.split("/");
        if (!run && sentTo.has(address)) continue;
        const session = sessions.find(item => item.id === address);
        if (!session) { notes.push("@" + name + " unknown"); continue; }
        await direct(address, run);
        // An idle session wakes on its tag, as it would on a direct message.
        const woke = session.online ? null : wakeAgent(project, address, session);
        notes.push("@" + name + (woke?.status === "waking" ? " sent, waking" : " sent"));
        continue;
      }
      const running = sessions.filter(item => item.peer === name && item.online && !sentTo.has(item.id));
      if (running.length) {
        for (const item of running) await direct(item.id);
        notes.push("@" + name + " sent to " + running.length + (running.length === 1 ? " session" : " sessions"));
        continue;
      }
      if (sessions.some(item => item.peer === name && sentTo.has(item.id))) continue;
      if (!startable(project).includes(name)) {
        notes.push("@" + name + " not available here");
        await refuseStart(project, target, "@" + name, `${name} is not available here`);
        continue;
      }
      notes.push("@" + name + (attachment ? " needs a text-only message to start" : await startFor(cfg, body, { harness: name }, { project, target, tag: "@" + name }, thread)));
    }
    return notes;
  }

  // Posts temmo's own system message in the chat the operator wrote in, so a refused tag start is visible there and not only
  // in the small per-message note. It rides the operator address as a system message (the same as a pattern-run failure notice).
  // In the project chat it is startOnly, so no running agent is woken by it. Best effort: a failed post leaves the note.
  async function refuseStart(project: Json, target: Json, tag: string, reason: Json) {
    const text = `${tag} did not start: ${reason}${/[.!]$/.test(reason) ? "" : "."}`;
    await postSystem(project, target, text, true);
  }

  async function postSystem(project: Json, target: Json, text: Json, startOnly = false) {
    const direct = typeof target === "string" && target.includes("#");
    const to = direct ? target : "all";
    await sendMessage(project.operator, to, text, { system: true, onPublished: project.hub.record, ...(direct ? { operatorThread: true } : startOnly ? { startOnly: true } : {}) }).catch(() => {});
  }

  // Starts a mention's session at the project's default start place (docs/configuration.md startPlace: OpenShell when
  // this project and harness offer it), one start per START_GAP_MS; returns the note after the tag. A tag posted inside
  // a thread runs in the thread's worktree and joins that thread, so it does not open a new one (docs/threads.md).
  // A refusal also posts a system message in the operator's chat (see refuseStart); so does a start that later ends on a usage limit.
  async function startFor(cfg: Json, body: Json, options: Json, report: Json, thread?: Json) {
    const refuse = async (note: Json, reason = note.replace(/^: /, "")) => {
      if (report) await refuseStart(report.project, report.target, report.tag, reason);
      return note;
    };
    if (isProjectPaused(cfg)) return refuse(": " + PROJECT_PAUSED, PROJECT_PAUSED + ". Resume new work to start it.");
    const checked = checkPrompt(body);
    if (checked.error) return refuse(": " + checked.error);
    // A tag posted in a thread runs in that thread's worktree and joins it; an unknown thread refuses the start.
    let inThread: Json = null;
    if (thread && report?.project?.threads) {
      inThread = await report.project.threads.startIn(thread).catch(() => null);
      if (!inThread) return refuse(": unknown thread", "the thread is unknown or belongs to another project");
    }
    const threadTree = inThread?.worktree && inThread.worktree !== taskRoot(report.project) ? inThread.worktree : "";
    // The place a tag start takes: the configured default place (OpenShell unless defaults.json names another), never a
    // hardcoded folder. In a thread it runs on the thread's worktree: in OpenShell there, else on the host.
    const { place: preferred, reason: noPlace } = await resolveStartPlace(cfg, options.harness, env, { places: startPlaces(report.project), check: checkGateway });
    if (!preferred) return refuse(": no sandbox", noSandboxRefusal(noPlace).replace(/^Not started, because /, "") + '. New session also offers "Run on this machine, no sandbox" for one start.');
    const where = threadTree && preferred !== "openshell" ? "worktree" : preferred;
    if (now() - lastStartAt < START_GAP_MS) return refuse(": wait 10 seconds between starts", "wait 10 seconds between starts");
    lastStartAt = now();
    // pi has no CLI start argv: it runs as a runner-owned rpc session (runner/adapters/pi.ts), so its tag start goes to
    // the runner. An OpenShell start with no configured shared sandbox is runner-owned too, as in the composer start, and
    // so is an OpenShell start on a thread's worktree, which the shared sandbox cannot mount.
    // A configured ACP agent has no start argv either; it has no sandbox install, so where OpenShell is the default the chat says it runs here.
    const hostOnly = hostOnlyAgent(options.harness, startPlaces(report.project).includes("openshell"), env);
    if (options.harness === "pi" || acpAgent(options.harness, env) || (where === "openshell" && (!openshellRunner(env) || threadTree))) {
      const placed = threadTree ? { place: where === "openshell" ? "openshell" : "worktree", worktreePath: threadTree } : { place: where };
      // An agent's tag names its mode, as the composer does: the note states it, and an agent that never asks has no default to fall to.
      const resolved = acpAgent(options.harness, env) ? agentStartMode(cfg.project, options.harness, placed.place, env) : null;
      if (resolved && "error" in resolved) return refuse(": " + resolved.error);
      const agentMode = resolved?.mode ?? "";
      const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
        .start({ project: cfg.project, harness: options.harness, prompt: checked.text, ...placed, system: options.system === true, ...(agentMode ? { permissionMode: agentMode } : {}), ...(options.model ? { model: options.model } : {}) })
        .catch(() => null);
      // An agent's note names where it runs and with which approvals, whether the start opened or was queued.
      const note = agentMode ? `${hostOnly ? ` on this machine, not in the sandbox (temmo has no sandbox install for ${hostOnly}),` : ""} in ${result?.body?.permissionMode ?? agentMode} mode` : "";
      if (result?.status === 202) return " queued: " + result.body.detail + (note ? ";" + note : "");
      if (!result || result.status !== 201) return refuse(": " + (result?.body?.error || "the session runner is unavailable"));
      if (inThread) await report.project.threads?.claim(result.body.session, { thread: inThread, prompt: checked.text });
      return note ? " starting" + note : " starting a new session";
    }
    // A tag start runs unattended, like a spawned member: Claude on the host takes auto unless defaults.json names a
    // claudePermissionMode; in OpenShell startSession runs it with bypassPermissions.
    const unattended = options.harness === "claude" && where !== "openshell" && autoDefaults(env)?.claudePermissionMode === undefined ? { claudePermission: "auto" } : {};
    const taggedStart = { ...options, ...unattended, prompt: checked.text, env, ...(threadTree ? { place: "folder", origin: threadTree } : { place: where }) };
    // Only the real launcher reports how its process ended; a replacement launcher keeps the options it always got.
    const watching = launch === startSession && Boolean(report);
    let finish!: (log: string) => void;
    const exited = new Promise<string>(resolve => { finish = resolve; });
    if (watching) taggedStart.onEnd = ({ log }: { log: string }) => finish(log);
    const result = launch === startSession
      ? await startSession(cfg, { ...taggedStart, requireRunCode: true })
      : await start(cfg, taggedStart);
    if (result.status === "failed") return refuse(" start failed: " + result.detail, "start failed: " + result.detail);
    if (inThread) await report.project.threads?.claim((result as Json).session, { thread: inThread, prompt: checked.text });
    if (watching) {
      void exited.then(log => {
        const notice = limitEndNotice({ tag: report.tag, harness: options.harness, model: options.model, log, now: now() });
        return notice ? postSystem(report.project, report.target, notice, true) : undefined;
      });
    }
    return " starting a new session";
  }

  function inboxOf(project: Json, peer: Json) {
    return project.inboxes.get(peer) || inboxTopic(project.cfg.project, peer);
  }

  function wakeAgent(project: Json, target: Json, session: Json) {
    if (hosted) return { status: "unsupported", detail: "The agent will receive this on its next poll." };
    const { wakes, cfg, statuses } = project;
    if (!session) return { status: "unsupported", detail: "This agent must register its local session before it can be woken." };
    // A runner-held harness that exited or went silent: the message waits behind a restart the operator is offered.
    const down = runnerHeld(cfg, target) ? downReason(ownedRecord(cfg, target)) : "";
    if (down) return { status: "offline", detail: `${down}; restart it to deliver the message`, restart: true };
    // A running session needs no wake; receipts show when it reads the message.
    if (session.online || runnerHeld(cfg, target) || statusOnline(statuses.get(target))) return { status: "online" };
    if (wakes.get(target)?.status !== "waking") {
      // at lets the UI drop the banner once the session reports after the wake began (visibleWake).
      const at = Date.now();
      wakes.set(target, { status: "waking", detail: "Waking the selected session.", at });
      void Promise.resolve().then(() => control("wake", session, { cfg })).then(
        result => wakes.set(target, { ...result, at }),
        () => wakes.set(target, { status: "failed", detail: "The session could not be woken.", at }),
      ).finally(broadcast);
    }
    return wakes.get(target);
  }

  // Latest msg time (ms) per sender address and per harness, from hub history already in memory.
  function lastMessages(project: Json) {
    const last = new Map();
    const note = (key: Json, at: Json) => { if (at > (last.get(key) || 0)) last.set(key, at); };
    for (const name of [project.topic, ...project.inboxes.values()]) {
      for (const event of project.hub.events(name)) {
        const envelope = parseEnvelope(event.message);
        if (envelope?.kind !== "msg" || !isValidName(envelope.from) || envelope.from === "operator") continue;
        const at = event.time * 1000;
        note(envelope.from, at);
        if (typeof envelope.session === "string" && SESSION_LABEL.test(envelope.session)) note(`${envelope.from}#${envelope.session}`, at);
      }
    }
    return last;
  }

  function agents(project: Json, last: Json) {
    const { cfg, statuses, wakes } = project;
    const allowed = (peer: Json) => peer !== "operator" && (!cfg.peers.length || cfg.peers.includes(peer));
    const found = new Map();
    for (const [id, at] of last) {
      const [peer, session] = id.split("#");
      if (session && allowed(peer)) found.set(id, { id, peer, session, seenAt: at, online: false });
    }
    for (const [id, state] of statuses) {
      const [peer, session] = id.split("#");
      if (!session || !allowed(peer)) continue;
      const seenAt = Date.parse(state.ts) || 0;
      found.set(id, { id, peer, session, seenAt, online: statusOnline(state), ...(state.parent ? { parent: state.parent } : {}) });
    }
    // Hooks refresh seenAt on every event; minute resolution keeps snapshot pushes to one per agent per minute.
    let root = "";
    try { root = projectRoot(cfg.project, env); } catch { /* no registered root */ }
    const newest = latestActivity(project);
    for (const { id, peer, session, online, offlineReason, offlineAt, seenAt, parent, cwd, name, identityName, activity, sandbox, model: hookModel, heldModel, runningJobs, runnerStatus, login: heldLogin } of listSessions(cfg)) {
      // The runner's model for a session it holds, else the one its hooks last recorded.
      const model = heldModel || hookModel;
      const login = heldLogin ?? (online && !runnerStatus ? reportedLogin(newest.get(id)) : null);
      const where = sessionPlace({ cwd, sandbox }, root), checkout = typeof cwd === "string" && isAbsolute(cwd) ? checkoutOf(cwd) : null;
      const started = typeof parent === "string" && PARENT.test(parent) ? parent : found.get(id)?.parent;
      found.set(id, {
        id, peer, session, online, seenAt, ...(runningJobs ? { runningJobs } : {}), ...(runnerStatus ? { runnerStatus } : {}), activeAt: Math.floor((seenAt || 0) / 60_000) * 60_000, registered: true, ...(started ? { parent: started } : {}),
        ...(typeof cwd === "string" && isAbsolute(cwd) ? { folder: cleanText(basename(cwd), ACTIVITY_NAME_MAX) } : {}),
        // An offline session whose worktree was deleted has nothing to resume, so its card is dropped.
        ...(worktreeGone({ cwd, online: online || Boolean(runningJobs), sandbox }, root) ? { gone: true } : {}),
        ...(cleanName(name) ? { name: cleanName(name) } : {}),
        // The name set_identity chose, which the sidebar lists as an agent (PM first), with its activity line.
        ...(cleanName(identityName) ? { identityName: cleanName(identityName) } : {}),
        ...(cleanName(identityName) && typeof activity === "string" && activity.trim() ? { activity: cleanText(activity, ACTIVITY_NAME_MAX) } : {}),
        ...(where ? { where: cleanText(where, ACTIVITY_NAME_MAX) } : {}), ...(checkout ? { checkout: { ...(checkout.branch ? { branch: cleanText(checkout.branch, ACTIVITY_NAME_MAX) } : {}), head: checkout.head.slice(0, 12), ...(checkout.detached ? { detached: true } : {}) } } : {}),
        ...(typeof model === "string" && model ? { model: cleanText(model, ACTIVITY_NAME_MAX) } : {}),
        ...(offlineReason ? { offlineReason: cleanText(offlineReason, ACTIVITY_NAME_MAX) } : {}),
        ...(offlineReason && offlineAt ? { offlineAt } : {}),
        ...(login ? { login } : {}),
      });
    }
    const prompts = firstPrompts(project), runNames = hosted ? null : sessionRunNames(cfg);
    for (const [id, data] of found) {
      if (cfg.owner) data.owner = cfg.owner; if (runNames?.has(id)) data.runName = runNames.get(id);
      data.lastMessageAt = last.get(id) || 0;
      // Without a harness name: the folder and the first prompt's words, from activity in memory.
      if (!data.name) {
        const name = fallbackName(data.folder || "", prompts.get(id));
        if (name) {
          data.name = name;
          data.generatedName = true;
        }
      }
      const wake = visibleWake(wakes.get(id), { ...data, statusAt: Date.parse(statuses.get(id)?.ts) || 0 });
      if (wake) data.wake = wake;
    }
    return withoutDisposed(cfg, [...found.values()]).sort((a, b) => b.lastMessageAt - a.lastMessageAt || b.seenAt - a.seenAt || a.id.localeCompare(b.id));
  }

  // Each session's newest activity row in memory.
  function latestActivity(project: Json) {
    const newest = new Map<string, Json>();
    for (const event of project.hub.events(project.activity)) {
      const item = activityItem(event);
      if (item && !item.subagent) newest.set(item.agent, item);
    }
    return newest;
  }

  // A session the runner does not hold ends its failed turn with the login error as its last row.
  function reportedLogin(row: Json) {
    if (row?.type !== "error" || row.tool || !loginFailure(peerOf(row.agent), row.output)) return null;
    return { ...loginNeed(peerOf(row.agent), { env: childEnv(env) }), at: row.time * 1000 };
  }

  // First prompt per session in activity history held in memory.
  function firstPrompts(project: Json) {
    const first = new Map();
    for (const event of project.hub.events(project.activity)) {
      const item = activityItem(event);
      if (item?.type === "prompt" && item.input && !first.has(item.agent)) first.set(item.agent, withoutAgentNotes(item.input));
    }
    return first;
  }

  // The latest time each sender posted a message: its replies to the operator and its broadcasts. An agent's replies sit in
  // its own peer inbox, so the project topic and every peer inbox cover them. A prompt answered in the terminal leaves no
  // reply on the bus, but the agent that asked posts again once it moves on.
  function latestPosts(project: Json) {
    const latest = new Map<string, number>();
    const topics = new Set([project.topic, ...project.inboxes.values()]);
    for (const topic of topics) {
      for (const item of entries(project.hub.events, topic, (e: Json) => e.kind === "Message")) {
        if (item.time > (latest.get(item.from) ?? 0)) latest.set(item.from, item.time);
      }
    }
    return latest;
  }

  // The project channel's events with the open prompts the hub held from before its window, oldest first.
  function channel(project: Json) {
    const held = project.hub.held(project.topic);
    return held.length ? [...held, ...project.hub.events(project.topic)] : project.hub.events(project.topic);
  }

  const decisions = createDecisions({ channel, outcomes });

  // Open approvals and unanswered questions per sender address, as chat entries the cards render. relevant(item) keeps an
  // ended session's open ask_question listed while the work it asked about goes on (an open task).
  function pendingBySender(project: Json, list: Json, persistent = false, relevant: (item: Json) => boolean = () => false) {
    const { ends, replies } = outcomes(channel(project));
    const online = new Set(list.filter((agent: Json) => agent.online).map((agent: Json) => agent.id));
    const liveMode = projectModeReader(project);
    let posts: Map<string, number> | undefined;
    // An ask_question the asker still lists as open (lib/questions.ts) waits on the phone alone, whatever the asker posts meanwhile.
    const stillAsked = (item: Json, id: string) => {
      const [peer, session] = String(item.from).split("#");
      if (!session || (ownedRecord(project.cfg, item.from)?.status === "ended" && !relevant(item))) return false;
      return openQuestions({ stateDir: project.cfg.stateDir, project: project.cfg.project, peer, session } as Cfg).some(q => q.id === id);
    };
    // The sender posted after this prompt: it moved on, so the prompt was answered elsewhere (its terminal).
    const movedOn = (item: Json) => ((posts ??= latestPosts(project)).get(item.from) ?? 0) > item.time
      && !stillAsked(item, item.question ?? item.approval?.id);
    const out = new Map();
    const add = (sender: string, item: Json) => { if (!out.has(sender)) out.set(sender, []); out.get(sender).push(item); };
    for (const item of entries(() => channel(project), project.topic, (e: Json) => e.kind === "Approval" || e.kind === "Question")) {
      if (item.kind === "Approval") {
        const approval = withModeControl(project.cfg, item.from, approvalState(liveMode, item.approval, ends, replies));
        if (approval.state !== "pending" || (approval.expiresAt && approval.expiresAt < Date.now()) || movedOn(item)) continue;
        // A view-only terminal approval blocks no card here: the count and the inbox list it, the terminal answers it.
        add(item.from, { ...item, project: project.cfg.project, approval, blocking: approval.terminal !== true, expiresAt: approval.expiresAt });
      } else if (item.question && !replies.has(item.question) && !ends.has(item.question) && !movedOn(item) && (persistent || online.has(item.from) || Date.now() - item.time * 1000 < ONLINE_MS)) {
        add(item.from, { ...item, project: project.cfg.project, blocking: IMPORTANT.test(item.body) });
      }
    }
    return out;
  }

  function projectDecisions(project: Json, runs: Json, list: Json) {
    const { tasks } = taskBoard(project.tasks, list, runs, project.tasks ? listOwned(project.cfg) : []);
    const agentsById = new Map<string, Json>(list.map((agent: Json) => [agent.id, agent]));
    const decisions = new Map();
    // The task a decision is about: one its text tags, its run's task, else the asker's only open task.
    function taskOf(item: Json, run: Json) {
      const tags = taskTags(item.body || "").map(match => match[2]);
      const owned = tasks.filter(task => task.owner === item.from && task.status !== "done");
      return tasks.find(task => tags.includes(task.id) || (run && (task.run === run.id || task.id === run.task)))
        ?? (owned.length === 1 ? owned[0] : null);
    }
    const runOf = (from: Json) => runs.find((run: Json) => Object.values(run.instances ?? {}).flat().includes(from)
      || Object.values(run.sessions ?? {}).includes(from));
    function add(key: Json, item: Json, run: Json) {
      const task = taskOf(item, run);
      // A done task closes the decisions asked about it.
      if (task?.status === "done") return;
      decisions.set(key, { ...item, key, project: project.cfg.project, agentName: agentsById.get(item.from)?.name,
        ...(run ? { run: run.id } : {}),
        ...(task ? { task: { id: task.id, title: task.title, priority: priorityOf(task) } } : {}) });
    }
    const openTask = (item: Json) => { const task = taskOf(item, runOf(item.from)); return Boolean(task) && task.status !== "done"; };
    for (const items of pendingBySender(project, [], true, openTask).values()) {
      for (const item of items) {
        const onMachine = hosted && item.approval?.tool === LIMIT_TOOL;
        add(item.question ?? item.approval.id, onMachine ? { ...item, onMachine } : item, runOf(item.from));
      }
    }
    if (!hosted) for (const run of runs) {
      if (run.status !== "suspended" || !run.suspension) continue;
      const { suspension } = run;
      add(suspension.id, { kind: "Suspension", suspension, from: suspension.caller || run.sessions?.[suspension.from] || suspension.from,
        time: (suspension.at ?? run.startedAt) / 1000 }, run);
    }
    return [...decisions.values()];
  }

  // Task questions waiting on the operator, as Decisions items; the task board links to them.
  function projectTaskQuestions(project: Json, runs: Json, list: Json) {
    if (!project.tasks) return [];
    const { tasks } = taskBoard(project.tasks, list, runs, listOwned(project.cfg));
    return tasks.filter(task => task.question && !task.question.answer && task.status !== "done").map(task => ({
      kind: "TaskQuestion", key: "task:" + task.id, project: project.cfg.project, from: String(task.question.by || ""),
      owner: task.owner,
      time: (task.question.at || task.updated || 0) / 1000, body: task.question.text, taskRow: task,
      task: { id: task.id, title: task.title, priority: priorityOf(task) },
    }));
  }

  // Agents' milestone posts on the project chat (send_to_all progress=true; older posts are to=all fyi notes), each with its
  // thread, newest first: posts share whole-second stamps, so arrival order breaks ties.
  function progressPosts(project: Json) {
    const threads = project.threads?.list() || [];
    return project.hub.events(project.topic).flatMap((event: Json) => {
      const envelope = parseEnvelope(event.message);
      if (envelope?.kind !== "msg" || envelope.to !== "all" || envelope.system === true || envelope.from === "operator") return [];
      if (envelope.progress !== true && (envelope.priority !== "fyi" || envelope.replyTo)) return [];
      const item = entry(event);
      if (item?.kind !== "Message") return [];
      const thread = threads.find((row: Json) => (row.sessions || []).includes(item.from));
      return [{ id: item.id, time: item.time, from: item.from, body: item.body, project: project.cfg.project,
        ...(thread ? { thread: { id: thread.id, title: thread.title } } : {}) }];
    }).reverse();
  }

  // Builds whose packet waits for Accept or Return, as Decisions items; taskRow is the row ReviewTask draws.
  function projectReviews(project: Json) {
    if (hosted || !project.tasks) return [];
    return awaitingReviews(project.tasks, { project: project.cfg.project, root: taskRoot(project) }).map(task => ({
      kind: "Review", key: "review:" + task.id + ":" + task.review.submission, project: project.cfg.project, from: "",
      time: (task.review.at || task.updated || 0) / 1000, body: "Review the build: " + task.title, taskRow: task,
      task: { id: task.id, title: task.title, priority: priorityOf(task) },
    }));
  }

  // Sessions with a run request still waiting for its click.
  function runAskers(project: Json) {
    return !hosted && runInTerminalEnabled(env) ? runWaitingSessions(project.cfg.stateDir, project.cfg.project) : new Set<string>();
  }

  // Addresses of the project's sessions in list that wait on the operator (sessionState "waiting").
  function waitingIds(project: Json, list: Json) {
    const pending = pendingBySender(project, list);
    // A run request puts its session in Waiting on you, as an approval or a question does.
    const asking = runAskers(project);
    return new Set(list.filter((agent: Json) => agent.login || waitingOn(pending.get(agent.id), Date.now()) || asking.has(agent.id)).map((agent: Json) => agent.id));
  }

  // What waits on the operator in one project, and how many (web/lib/attention.js). The snapshot sends both, so the
  // inbox, the bell, the Agenda and every badge show one list and its length. list is every session, gone ones included.
  function projectWaiting(project: Json, runs: Json, list: Json, questions: Json[]) {
    const known = new Set(list.map((agent: Json) => agent.id));
    const asking = runAskers(project);
    const prompts = Map.groupBy(projectDecisions(project, runs, list), (item: Json) => item.kind !== "Suspension" && known.has(item.from) ? item.from : "");
    const given: [Json[], number, Json[], Json[]] = [list.map((agent: Json) => ({ ...agent, pending: prompts.get(agent.id), waiting: asking.has(agent.id) })), Date.now(),
      questions, [...(prompts.get("") ?? []), ...projectReviews(project)]];
    const names = new Map(list.map((agent: Json) => [agent.id, agent.name]));
    const items = waitingItems(...given).map((item: Json) => item.kind === "Login"
      ? { kind: "Login", key: "login:" + item.from, project: project.cfg.project, agentName: names.get(item.from), from: item.from, time: item.login.at / 1000, body: item.login.name + " is not logged in" }
      : item.kind !== "RunRequest" ? item
      : { ...item, key: "run:" + item.from, project: project.cfg.project, agentName: names.get(item.from), time: 0, body: "Asks to run a script" });
    return { items, count: attentionCount(...given) };
  }

  // Sessions that still have a place to run: an offline one whose worktree was deleted is left out of cards and counts.
  function placed(list: Json) {
    return list.filter((agent: Json) => !agent.gone);
  }

  // Home and Sessions cards: each session's facts for sessionState(), its last action and running subagents. questions is projectTaskQuestions().
  function sessionCards(project: Json, list: Json, mode: Json, questions: Json[]) {
    const { cfg, statuses } = project;
    const shown = placed(list);
    const rows = groupSubagents(activityRows(activityList(project)));
    const latest = new Map();
    const lastAction = new Map();
    const runs = new Map();
    for (const row of rows) {
      latest.set(row.agent, row);
      if (row.type === "subagent") {
        if (!row.done) { if (!runs.has(row.agent)) runs.set(row.agent, []); runs.get(row.agent).push(row); }
        if (row.last) lastAction.set(row.agent, { tool: row.last.tool, summary: row.last.summary, time: row.last.time, subagent: row.kind || "agent" });
      } else if (row.tool && (row.type === "tool_call" || row.type === "tool_result" || row.type === "error")) {
        lastAction.set(row.agent, { tool: row.tool, summary: summarize(row.input).slice(0, 160), time: row.time });
      }
    }
    const pending = pendingBySender(project, list);
    const membership = rolesByAddress(listRuns(cfg));
    const asking = runAskers(project);
    const asked = new Set(questions.flatMap(item => [item.from, item.owner]));
    const turns = turnStarts(rows);
    const ends = turnEnds(rows);
    return cardWork.decorate(project, shown.map((agent: Json) => {
      const row = latest.get(agent.id);
      const lastAt = row ? Math.max(row.time, ...(row.rows || []).map((r: Json) => r.time)) * 1000 : 0;
      const open = row && row.type === "tool_call" && !row.result;
      // Unfinished runs; the browser counts only those with a row in the last 2 min (runState).
      const subagents = (runs.get(agent.id) || []).map((run: Json) => ({ id: run.id, agent: run.agent, run: run.run, kind: run.kind, model: run.model, description: run.description, steps: run.steps, time: run.time, lastTime: run.lastTime, last: run.last, open: run.open }));
      return {
        ...agent, project: cfg.project, harness: peerOf(agent.id), online: shownOnline(agent), lastActivityAt: lastAt, ...(open ? { openCallAt: lastAt } : {}), ...(turns.has(agent.id) ? { turnStartAt: turns.get(agent.id) } : {}), ...(ends.has(agent.id) ? { turnEndAt: ends.get(agent.id) } : {}),
        // Only the Stop hook's own "hold" status marks a hold; an ordinary turn end publishes "stop".
        afkHold: mode !== "off" && statuses.get(agent.id)?.event === "hold" && row?.type === "stop",
        ...(lastAction.has(agent.id) ? { lastAction: lastAction.get(agent.id) } : {}), subagents, pending: pending.get(agent.id) || [],
        ...(asking.has(agent.id) ? { waiting: true } : {}), ...(asked.has(agent.id) ? { taskQuestion: true } : {}),
        ...(membership.get(agent.id) ? { team: membership.get(agent.id)?.team, role: membership.get(agent.id)?.role } : {}),
        ...cardContext(cfg, { ...agent, harness: peerOf(agent.id) }, env),
      };
    }));
  }

  /** Each session's finished subagent runs, newest first and capped, for the sidebar; gone sessions keep theirs. */
  function finishedRuns(project: Json): Map<string, Json[]> {
    const done = new Map<string, Json[]>();
    for (const run of groupSubagents(activityRows(activityList(project)))) {
      if (run.type !== "subagent" || !run.done) continue;
      if (!done.has(run.agent)) done.set(run.agent, []);
      done.get(run.agent)?.push({ id: run.id, agent: run.agent, run: run.run, kind: run.kind, description: run.description, steps: run.steps, time: run.time, lastTime: run.lastTime, done: true });
    }
    for (const [agent, runs] of done) done.set(agent, runs.reverse().slice(0, FINISHED_RUNS));
    return done;
  }

  function harnesses(project: Json, list: Json, last: Json) {
    const names = project.cfg.peers.length ? project.cfg.peers : [...new Set(list.map((agent: Json) => agent.peer))].sort();
    return names.map((id: Json) => {
      const sessions = list.filter((agent: Json) => agent.peer === id);
      return { id, lastMessageAt: last.get(id) || 0, activeAt: Math.max(0, ...sessions.map((agent: Json) => agent.activeAt || 0)), sessions: sessions.length, online: sessions.filter((agent: Json) => agent.online).length };
    });
  }

  // Ticks for an operator message: read when every recipient read it, delivered when one was online then or since.
  function receiptOf(project: Json, item: Json, list: Json, reads: Json) {
    // A start-only post has no recipient to wait on: its tag starts a session with no inbox position for it.
    if (item.startOnly) return "";
    const at = item.time * 1000;
    const [peer, session] = item.to.split("#");
    const targets = list.filter((agent: Json) => agent.session && (peer === "all" || agent.peer === peer) && (!session || agent.session === session));
    // Sessions online when the UI first saw the message; history older than ONLINE_MS has no such snapshot.
    if (!project.recipients.has(item.id)) {
      project.recipients.set(item.id, new Set(Date.now() - at < ONLINE_MS ? targets.filter((agent: Json) => agent.online).map((agent: Json) => agent.id) : []));
      for (const id of project.recipients.keys()) { if (project.recipients.size <= RECIPIENTS_MAX) break; project.recipients.delete(id); }
    }
    const online = project.recipients.get(item.id);
    const read = reads.get(item.id) || new Set();
    // Only a hook's read receipt moves a tick: being online says nothing about whether the agent has the message.
    if (session) return read.has(item.to) ? "read" : "sent";
    // A broadcast waits only for sessions online at send time; without any, for the sessions that read it.
    const waiting = online.size ? [...online] : [...read];
    if (waiting.length && waiting.every(id => read.has(id))) return "read";
    return read.size ? "delivered" : "sent";
  }

  function entries(events: Json, name: Json, keep: Json) {
    return events(name).map(entry).filter((item: Json) => item && keep(item));
  }

  // Operator answers to questions and approvals on the project topic, each linked to the ask it answers (replyTo).
  function answersOf(events: Json, topic: Json) {
    const asks = new Map();
    for (const item of topic) {
      if (item.kind === "Question") asks.set(item.question, { asker: item.from });
      if (item.kind === "Approval") asks.set(item.approval.id, { asker: item.from, approval: item.approval });
    }
    return events.flatMap((event: Json) => {
      const reply = readReply(event);
      const ask = reply && !reply.skipped && asks.get(reply.id);
      if (!ask) return [];
      const decision = ask.approval ? replyDecision(ask.approval, reply.answer) : null;
      return [{ id: event.id, time: event.time, asker: ask.asker, question: reply.id, body: answerText(decision, reply.answer), by: replyBy(event) }];
    });
  }

  function queueEntry(item: Json) {
    if (item.kind !== "Message" || item.from !== "operator" || !item.thread || typeof item.to !== "string") return false;
    const [peer, session, ...extra] = item.to.split("#");
    return isValidName(peer) && typeof session === "string" && SESSION_LABEL.test(session) && !extra.length;
  }

  // Zoom by sender: the whole project, one harness, or one session's direct thread.
  function messages(project: Json, { harness, session }: { harness: string; session: string }, agentList: Json, { events = project.hub.events, archived = false } = {}) {
    const reads = archived ? readReceipts(events(project.receipts), new Map(), Infinity) : project.reads;
    const activity = (session?: Json) => activityList(project, session, events);
    const sharedEvents = events(project.topic);
    const topic = sharedEvents.map(entry).filter(Boolean);
    const answers = answersOf(sharedEvents, topic);
    const answered = new Set(answers.map((answer: Json) => answer.question));
    // An answer shows as an operator message, so the bus Reply entry it came from goes.
    const shared = topic.filter((item: Json) => !(item.kind === "Reply" && answered.has(item.question)));
    const states = new Map();
    const local = new Set(agentList.filter((agent: Json) => agent.registered).map((agent: Json) => agent.id));
    let registry: Map<string, Json> | undefined;
    const idle = new Map<string, boolean>();
    // A queued message to an idle host Claude session that no push reaches waits for its next terminal turn.
    const stuck = (to: string): boolean => {
      if (!idle.has(to)) {
        registry ??= new Map(listSessions(project.cfg).map((s: Json) => [s.id, s]));
        idle.set(to, !runnerHeld(project.cfg, to) && idleUnreachable(registry.get(to), { env, cfg: project.cfg }));
      }
      return idle.get(to) as boolean;
    };
    const withQueue = (items: Json) => items.map((item: Json) => {
      if (!queueEntry(item)) return item;
      if (!states.has(item.to)) {
        const [peer, session] = item.to.split("#");
        states.set(item.to, readState(statePath({ ...project.cfg, peer, session })));
      }
      const state = states.get(item.to);
      const current = queuedMessage(item, state);
      if (!current) return { ...item, ...state.queue[item.id], queueStatus: "Canceled" };
      const claimed = state.seen.includes(item.id);
      const read = reads.get(item.id)?.has(item.to);
      if (!archived && local.has(item.to) && !claimed && !read) return { ...current, queued: true, ...(stuck(item.to) ? { idleUnread: true } : {}) };
      return claimed && !read ? { ...current, queueStatus: "Claimed for delivery" } : current;
    });
    let list;
    if (session) {
      // A system message rides the operator's address, so it belongs in the operator's thread with that session.
      const fromOperator = (item: Json) => item.from === "operator" || item.system === true;
      // A session's chat is its direct messages with the operator. A thread post, and the copy a listening session got of one, belong to the thread view.
      const thread = (item: Json) => item.thread && !item.channelOf && ((fromOperator(item) && item.to === session) || (item.from === session && item.to === "operator"));
      const inbox = entries(events, inboxOf(project, peerOf(session)), () => true);
      const sent = withQueue(inbox);
      list = [...sent.filter(thread), ...terminalPrompts(project, activity(session), [...topic, ...sent]),
        ...shared.filter((item: Json) => item.from === session).map((item: Json) => ({ ...item, scope: "all" })),
        ...answers.filter((answer: Json) => answer.asker === session).map(answerMessage)];
    } else if (harness) {
      const related = (item: Json) => peerOf(item.from) === harness || peerOf(item.to) === harness || mentions(item.body, harness);
      list = [...shared.filter(related).map((item: Json) => ({ ...item, scope: "all" })),
        ...withQueue(entries(events, inboxOf(project, harness), (item: Json) => item.kind === "Message"))];
    } else {
      const peers = new Set([...project.inboxes.keys(), ...activity().map((item: Json) => peerOf(item.agent))]);
      const inbox = [...peers].flatMap(peer => entries(events, inboxOf(project, peer), () => true));
      const sent = [...topic, ...withQueue(inbox)];
      // Inbox direct sends stay in session threads; they only suppress terminal echoes here.
      // An agent's answer to a project-chat @mention (mentionedIn "all") also shows here, quoting the post it answers.
      const mentions = new Map(inbox.filter(item => item.from === "operator" && item.mentionedIn === "all").map(item => [item.id, item]));
      // Only the mention's addressee answers it here; a reply from another session stays out.
      const mentionReplies = inbox.filter(item => item.thread && item.to === "operator" && mentions.has(item.replyOf) && item.from === mentions.get(item.replyOf).to)
        .map(item => ({ ...item, quote: { id: item.replyOf, sender: "operator", body: String(mentions.get(item.replyOf).body || "").slice(0, QUOTE_MAX) } }));
      list = [...shared, ...mentionReplies, ...answers.map(answerMessage), ...terminalPrompts(project, activity(), sent)];
    }
    const { ends, endMeta, replies, senders } = outcomes(sharedEvents);
    // A reply carries its replied message's sender and opening text, even when that message is off the page.
    const byId = new Map(list.map(item => [item.id, item]));
    // A reply to a session's final text names that text's activity row; the rows are read only when a reply needs one.
    let texts: Map<string, Json> | undefined;
    const said = (id: string) => (texts ??= new Map(activity(session).filter((row: Json) => row.type === "text").map((row: Json) => [row.id, row]))).get(id);
    const quoted = (item: Json) => {
      const message = item.replyOf && byId.get(item.replyOf);
      const row = !message && item.replyOf && said(item.replyOf);
      const original = message || (row && { id: row.id, sender: row.agent, body: row.output });
      if (original) return { ...item, quote: { id: original.id, sender: original.sender || original.from, body: String(original.body || "").slice(0, QUOTE_MAX) } };
      // An operator reply sent as quoted text (an unlinkable id) shows the same card, with nothing to link to.
      const split = item.kind === "Message" && item.from === "operator" && !item.quote ? splitQuotedReply(item.body) : null;
      return split ? { ...item, body: split.body, quote: { id: "", sender: split.quote.sender, body: split.quote.body.slice(0, QUOTE_MAX) } } : item;
    };
    const sorted = list.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    const recent = new Set(sorted.slice(-MAX_MESSAGES));
    const liveMode = projectModeReader(project);
    return sorted.filter(item => archived || recent.has(item) || (session && item.queued))
      .map(item => {
        if (item.kind === "Approval") return { ...item, approval: withModeControl(project.cfg, item.from, approvalState(liveMode, item.approval, ends, replies, senders)) };
        // A PR request's card shows its outcome once closed: created (with the url), dismissed, or the failure.
        if (item.kind === "CreatePr") {
          const end = endMeta.get(item.createPr.id);
          if (!end) return item;
          return { ...item, createPr: { ...item.createPr, state: ends.get(item.createPr.id), ...(end.url ? { url: end.url } : {}), ...(end.why ? { why: end.why } : {}) } };
        }
        if (item.kind === "Question" && replies.has(item.question)) {
          const by = senders.get(item.question)[0];
          return { ...item, answer: replies.get(item.question)[0], ...(by ? { answeredBy: by } : {}) };
        }
        if (item.kind === "Question" && ends.get(item.question) === "skipped") return { ...item, skipped: true };
        const stated = item.from === "operator" && item.kind === "Message" && item.to && !item.terminal && !item.receipt && !item.replyTo ? { ...item, receipt: receiptOf(project, item, agentList, reads) } : item;
        return quoted(stated);
      });
  }

  // The thread view's feed (docs/threads.md "Thread view"): the thread's channel posts, oldest first, in the chat
  // message shape; the thread itself is the addressee, so rows read like the session chat's.
  function threadPosts(project: Json, id: string, agentList: Json): Json[] {
    const posts = project.hub.events(threadTopic(project.cfg.project, id))
      .map(entry).filter((item: Json) => item?.kind === "Message")
      .map((item: Json) => ({ ...item, to: "all" }));
    // Agents answer the operator directly, so each thread session's chat joins the feed; a channel post's per-recipient copies stay out.
    const sessions: string[] = project.threads?.list()?.find((thread: Json) => thread.id === id)?.sessions || [];
    const direct = sessions.flatMap(session => messages(project, { harness: peerOf(session), session }, agentList))
      .filter((item: Json) => !item.channelOf && !item.queued);
    const seen = new Set();
    return [...posts, ...direct].filter((item: Json) => !seen.has(item.id) && seen.add(item.id))
      .sort((a: Json, b: Json) => a.time - b.time || String(a.id).localeCompare(String(b.id)));
  }

  // Show system prompts and typed prompts in chat, with typed echoes removed.
  function terminalPrompts(project: Json, activity: Json, sent: Json) {
    const owned = new Set(listOwned(project.cfg).map((record: Json) => record.address));
    const prompts = activity.filter((item: Json) => item.type === "prompt" && item.input && (item.system || operatorPrompt(item.input)));
    return terminalMessages(prompts, sent, (agent: string) => owned.has(agent));
  }

  // pending, sent (answered, the hook has not read it yet), or the end reason; with the decision or answers that applied.
  // A terminal card also carries the live mode, so its hint never says AFK is off once the operator is back away.
  function approvalState(projectMode: Json, approval: Json, ends: Json, replies: Json, senders = new Map()) {
    const decisions = (replies.get(approval.id) || []).map((answer: Json) => replyDecision(approval, answer));
    const at = decisions.findIndex(Boolean);
    const decision = decisions[at];
    const by = senders.get(approval.id)?.[at];
    const state = ends.get(approval.id) || (decision ? "sent" : "pending");
    return {
      ...approval, state,
      ...(approval.terminal ? { mode: projectMode(), terminal: inTerminal(approval, projectMode()) } : {}),
      ...(decision ? { decision: decision.behavior, ...(decision.answers ? { answers: decision.answers } : {}), ...(by ? { by } : {}) } : {}),
    };
  }

  // The project's latest operator mode, read once per snapshot and shared by every card that needs it.
  function projectModeReader(project: Json) {
    let mode;
    return () => (mode ??= explainMode(modeRecord([project])).mode.mode);
  }

  function approvalItem(project: Json, id: Json) {
    if (typeof id !== "string" || !APPROVAL_ID.test(id)) reject(400, "Invalid approval");
    const item = channel(project).map(entry).find((e: Json) => e?.kind === "Approval" && e.approval.id === id);
    if (!item) reject(404, "Unknown approval");
    return item;
  }

  // skipping: a Skip answers nothing, so it may close a card only the terminal can answer.
  function findApproval(project: Json, id: Json, { skipping = false } = {}) {
    const item = approvalItem(project, id);
    const events = channel(project);
    if (!skipping && inTerminal(item.approval, projectModeReader(project)())) reject(409, "Answer this in the terminal");
    const { ends } = outcomes(events);
    if (ends.has(id) || (item.approval.expiresAt && item.approval.expiresAt < Date.now())) reject(409, CLOSED_REQUEST);
    if (!skipping && promptDied(project, item)) reject(409, CLOSED_REQUEST);
    return item.approval;
  }

  // Publishes an allow/deny decision, or the answers to a choice, as the reply the hook waits on.
  async function answerApproval(project: Json, id: Json, { decision, answers }: { decision?: string; answers?: Json }, by: string | undefined, key?: string) {
    const { approval } = approvalItem(project, id);
    let answer: string;
    if (approval.questions) {
      if (!answers || typeof answers !== "object" || Array.isArray(answers)) reject(400, "Answer every question");
      answer = JSON.stringify(answers);
      if (answer.length > ANSWER_MAX_CHARS || !parseChoice(approval.questions, answer)) reject(400, "Answer every question");
    } else {
      // "always" allows the tool kind for the rest of a runner-owned Cursor session (lib/approvals.ts replyDecision).
      if (!["allow", "always", "deny"].includes(decision as string)) reject(400, "Decision must be allow, always or deny");
      if (decision === "always" && !(approval.owned && (approval.harness === "cursor" || acpAgent(approval.harness, env)))) reject(400, "Always is offered only for runner-owned Cursor and ACP agent sessions");
      answer = decision as string;
    }
    const status = approval.questions ? "Answer sent" : decision === "allow" ? "Allow sent" : decision === "always" ? "Allow for this session sent" : "Deny sent";
    const reply = `reply ${id} ${answer}`, valid = (value: string) => replyDecision(approval, value);
    // Only a signature answers a signed card, so a plain reply sent to its id is no earlier try.
    if (!approval.signed && await decisions.sentBefore(project, id, reply, by, key, valid, approval.expiresAt)) return { sent: true, status };
    findApproval(project, id);
    if (approval.tool === LIMIT_TOOL) return answerLimit(project, approval, answer);
    if (approval.tool === SANDBOX_CHANGE_TOOL) return answerSandboxChange(project, id, decision, by);
    if (approval.tool === PREVIEW_TOOL) return answerPreview(project, id, decision, by);
    if (approval.signed) return answerSigned(project, approval, answer, by);
    await decisions.publishReply(project, id, reply, by, { valid, key });
    return { sent: true, status };
  }

  // The Create PR card's tap (lib/pr-card.ts): the thread is resolved from the requester's session address, never from
  // anything the agent claimed, then the host opens the PR exactly like the thread's Diff tab does. The outcome closes
  // the card and posts to the channel, where the requesting agent can read it.
  async function openPrRequest(project: Json, { id, decision }: { id: string; decision: string }, by: string | undefined) {
    if (hosted) reject(403, "Pull requests are opened on the host machine");
    const events = project.hub.events(project.topic);
    const item = events.map(entry).find((e: Json) => e?.kind === "CreatePr" && e.createPr.id === id);
    if (!item) reject(404, "Unknown PR request");
    if (outcomes(events).ends.has(id)) reject(409, CLOSED_REQUEST);
    const close = (reason: string, extra: Json = {}) =>
      publish(project.cfg, project.topic, approvalEnd(project.operator, id, reason, extra), { title: "PR request", priority: 1, onPublished: project.hub.record });
    if (decision === "dismiss") {
      await close("skipped");
      return { status: "Dismissed" };
    }
    // The thread may have gained its branch after the card was published, so read a fresh record before opening.
    await project.threads?.refresh?.();
    const thread = project.threads?.list?.().find((t: Json) => t.sessions?.includes(item.sender));
    if (!thread) {
      await close("cancelled", { why: "this session belongs to no thread" });
      return { status: "Refused", why: "this session belongs to no thread" };
    }
    if (!thread.branch || !thread.worktree) {
      await close("cancelled", { why: "the thread has no branch to open a PR from" });
      return { status: "Refused", why: "the thread has no branch to open a PR from" };
    }
    try {
      const opened = await land.open(thread.branch, thread.worktree, item.createPr.note || undefined);
      const number = Number(opened.url.split("/").pop());
      if (!thread.prs?.some((pr: Json) => pr.number === number)) {
        await project.threads.handle({ op: "attach-pr", thread: thread.id, pr: { number, url: opened.url, head: thread.branch, base: "main", state: "open" } });
      }
      await close("allowed", { url: opened.url });
      await sendMessage(project.operator, "all", `PR #${number} opened: ${opened.url}${by ? " · by " + by : ""}`, { system: true, onPublished: project.hub.record }).catch(() => {});
      return { status: opened.created ? "PR opened" : "PR exists", url: opened.url };
    } catch (err: Json) {
      const why = err instanceof LandRefused ? err.message : String(err?.message || err);
      await close("cancelled", { why });
      return { status: "Refused", why };
    }
  }

  // A sandbox change card (lib/sandbox-proposal.ts): the tap applies on this host, like the limit card's pick and the
  // run-in-terminal click. Nothing here reads a bus reply: a forged `reply <id> allow` leaves the proposal pending.
  // The O_EXCL claim in applySandboxChange / denySandboxChange makes a proposal apply exactly once per machine.
  async function answerSandboxChange(project: Json, id: string, decision: Json, by: string | undefined) {
    if (hosted) reject(403, "Sandbox changes apply on the host machine");
    if (!["allow", "deny"].includes(decision as string)) reject(400, "Decision must be allow or deny");
    const cards = project.hub.events(project.topic)
      .map((event: Json) => parseEnvelope(event.message))
      .filter((e: Json) => (e?.kind === "approval" || e?.kind === "approval-view") && e.id === id);
    // A second card under this id could have swapped the change after the operator read the first one.
    if (cards.length !== 1) reject(409, "Two cards share this proposal id; ask the agent to propose again");
    const raw = cards[0];
    if (raw.kind !== "approval" || raw.tool !== SANDBOX_CHANGE_TOOL) reject(404, "Unknown sandbox change");
    const where = { stateDir: project.cfg.stateDir, project: project.cfg.project, id, by: by || "operator" };
    const session = typeof raw.session === "string" ? raw.session : undefined;
    if (decision === "deny") {
      const denied = denySandboxChange({ ...where, why: "denied from the phone UI" });
      if (denied.status !== "denied") reject(409, CLOSED_REQUEST);
      await announceChangeDecision(project.operator, { id, session, reason: "denied", detail: `denied by ${by || "operator"}`, system: true, onPublished: project.hub.record });
      return { sent: true, status: "Deny sent" };
    }
    const applied = await applySandboxChange({ ...where, change: raw.change, env });
    if (applied.status === "already") reject(409, CLOSED_REQUEST);
    if (applied.status === "failed") {
      await announceChangeDecision(project.operator, { id, session, reason: "cancelled", detail: applied.why, system: true, onPublished: project.hub.record });
      return { status: "Refused", why: applied.why };
    }
    await announceChangeDecision(project.operator, { id, session, reason: "allowed", detail: applied.detail, system: true, onPublished: project.hub.record });
    return { status: "Applied", detail: applied.detail };
  }

  // A preview card (lib/previews.ts): the tap opens the port here. As with a sandbox change, a bus reply opens nothing.
  async function answerPreview(project: Json, id: string, decision: Json, by: string | undefined) {
    if (hosted) reject(403, "Previews open on the agent machine");
    if (decision !== "allow" && decision !== "deny") reject(400, "Decision must be allow or deny");
    const cards = project.hub.events(project.topic).map((event: Json) => parseEnvelope(event.message))
      .filter((e: Json) => (e?.kind === "approval" || e?.kind === "approval-view") && e.id === id);
    if (cards.length !== 1) reject(409, "Two cards share this request id; ask the agent to propose again");
    const [{ from, session, port, reason: asked }] = cards;
    const request = previewRequest(port, asked);
    if (request.error !== undefined) reject(400, request.error);
    const address = `${from}#${session}`;
    const { opened, why } = await previews.answer(project.cfg, { id, session: address, port: request.port, reason: request.reason, by: by || "operator" }, decision);
    const reason = opened ? "allowed" : decision === "deny" ? "denied" : "cancelled";
    const told = `preview of port ${request.port} ${opened ? "opened" : decision === "deny" ? "denied" : `not opened: ${why}`}`;
    await publish(project.cfg, project.topic, approvalEnd(project.operator, id, reason, { session, ...(why ? { why } : {}) }),
      { title: "temmo preview", priority: 1, onPublished: project.hub.record }).catch(() => {});
    await sendMessage(project.operator, address, told, { system: true, priority: "fyi", onPublished: project.hub.record }).catch(() => {});
    if (why) return { status: "Refused", why };
    return { sent: true, status: opened ? "Preview opened" : "Deny sent" };
  }

  // A limit card's pick: "Wait for reset" acknowledges; a replacement starts a session (lib/limit-alert.ts chooseLimit). No bus reply: no hook waits.
  // A signed-approval card: Allow publishes an Ed25519 approval bound to this card, session, tool and input hash (lib/approval-signer.ts).
  async function answerSigned(project: Json, approval: Json, answer: Json, by: string | undefined) {
    if (answer !== "allow" && answer !== "deny") reject(400, "Decision must be allow or deny");
    if (answer === "allow" && hosted) reject(403, "Sign approvals on the agent machine");
    const reply = answer === "allow"
      ? `allow ${signApproval(ensureApprovalKey(env), { session: approval.signed.session, tool: approval.tool, inputHash: approval.signed.inputHash, requestId: approval.id, ...(isGithubLogin(by) ? { by } : {}) })}`
      : "deny";
    await decisions.publishReply(project, approval.id, `reply ${approval.id} ${reply}`, by, { valid: (value: string) => replyDecision(approval, value) });
    return { sent: true, status: answer === "allow" ? "Signed allow sent" : "Deny sent" };
  }

  async function answerLimit(project: Json, approval: Json, answer: Json) {
    if (hosted) reject(403, "Handle usage limits on the agent machine");
    const label = Object.values(parseChoice(approval.questions, answer) ?? {})[0];
    // Text typed in Other, not a listed option, names a harness or model (lib/limit-alert.ts typedReplacement).
    const listedOption = (approval.questions?.[0]?.options ?? []).some((o: Json) => o.label === label);
    const result = await chooseLimit(project.cfg, { id: approval.id, ...(listedOption ? { label } : { typed: label }), start, env });
    if (result.status === "duplicate") reject(409, result.detail);
    if (result.status === "failed") reject(400, result.detail);
    // The pick closes the card on every phone: no second pick, and the waiting dot clears.
    await publish(project.cfg, project.topic, limitEndMessage(project.cfg, approval.id, "answered")).catch(() => {});
    if (result.status === "waiting") return { sent: true, status: "Waiting for reset" };
    return { sent: true, status: `Started ${result.session}`, session: result.session, detail: result.detail };
  }

  /**
   * Skip: closes an open decision without answering it. An approval, choice, question or limit card gets an approval-end with reason
   * "skipped" and no reply, so a waiting hook returns no decision and the harness's own prompt stays in charge; a view-only
   * terminal card is dismissed the same way. A task question is
   * cleared with a progress line. A runner-owned approval has no terminal prompt to fall back on, so it cannot be skipped.
   */
  async function skipDecision(project: Json, { id, taskId, asked }: { id?: Json; taskId?: Json; asked?: Json }, by: string | undefined) {
    const who = by ? `operator:${by}` : "operator";
    if (taskId !== undefined) {
      if (hosted) reject(403, "Skip task questions on the agent machine");
      if (!project.tasks || typeof taskId !== "string") reject(400, "Give the task id");
      const result = { status: "Skipped", detail: taskId };
      let task;
      try { task = project.tasks.get(taskId); }
      catch (err: Json) {
        if (err instanceof TaskNotFoundError) return result;
        reject(404, err.message);
      }
      if (!task.question || task.question.answer || (asked !== undefined && task.question.at !== asked)) reject(409, "This task has no open question");
      try { await project.tasks.update(taskId, { ask: null, progress: { by: who, text: SKIPPED_PROGRESS } }); }
      catch (err: Json) {
        if (err instanceof TaskNotFoundError) return result;
        reject(400, err.message);
      }
      broadcast();
      return result;
    }
    if (typeof id !== "string" || !APPROVAL_ID.test(id)) reject(400, "Invalid decision");
    const items = channel(project).map(entry);
    const hasApproval = items.some((e: Json) => e?.kind === "Approval" && e.approval.id === id);
    if (!hasApproval && !items.some((e: Json) => e?.kind === "Question" && e.question === id)) return { status: "Skipped" };
    await decisions.resolve(project, id, async (_events: Json, replies: Json) => {
      if (hasApproval) {
        const approval = findApproval(project, id, { skipping: true });
        if (approval.owned) reject(409, "A runner session has no terminal prompt; answer this request");
        if (replies.some((value: Json) => replyDecision(approval, value))) reject(409, CLOSED_REQUEST);
        if (approval.tool === LIMIT_TOOL) {
          if (hosted) reject(403, "Handle usage limits on the agent machine");
          const result = await skipLimit(project.cfg, id);
          if (result.status !== "skipped") reject(409, result.detail);
        }
      } else if (replies.length) reject(409, CLOSED_REQUEST);
      const end = encodeEnvelope("approval-end", { from: "operator", id, reason: "skipped", ...(by ? { by } : {}), ts: new Date().toISOString() }, project.cfg.wire);
      await publish(project.cfg, project.topic, end, { title: "temmo approval skipped", priority: 1, onPublished: project.hub.record });
    });
    return { status: "Skipped" };
  }

  // An A2UI surface action: a choice's picks become the answers object, a question's text the reply body.
  async function answerSurface(project: Json, answer: Json, by: string | undefined, key?: string) {
    if (answer.kind === "approval") {
      const { approval } = approvalItem(project, answer.id);
      const answers = approval.questions && answer.picks ? choiceAnswers(approval.questions, answer.picks, answer.other) : undefined;
      return answerApproval(project, answer.id, { decision: answer.decision, answers }, by, key);
    }
    const text = answer.body.trim();
    if (!/^[a-f0-9]{12}$/.test(answer.question) || !text || text.length > 2000) reject(400, "Enter 1–2000 characters");
    const reply = `reply ${answer.question} ${text}`;
    if (Buffer.byteLength(reply) > MESSAGE_MAX_BYTES) reject(400, "Reply exceeds the size limit");
    await decisions.publishReply(project, answer.question, reply, by, { key });
    return { sent: true };
  }

  // Harnesses each project can start, cached because it scans PATH.
  function startable(project: Json) {
    if (hosted) return [];
    if (!project.startable || Date.now() - project.startable.at > STARTABLE_CACHE_MS) project.startable = { at: Date.now(), list: availableHarnesses(project.cfg, env) };
    return project.startable.list;
  }

  // Every harness Home can start or has a reading for, with its open windows; the page draws the bars and the warning.
  function accountUsage(available: readonly string[]) {
    const recorded = readAccountUsage(stateDir(env));
    return { warnPercent: usageWarnPercent(env), harnesses: [...new Set([...available, ...Object.keys(recorded)])].map(harness => ({ harness, windows: recorded[harness] ?? [] })) };
  }

  // The runner reads the plans while Home is open: this runs at each load and keepalive of a Home page, and the runner paces the reads.
  async function refreshUsage() {
    if (hosted || usageRefresh) return;
    usageRefresh = true;
    try {
      const reply = await runner({ socket: runnerSocket(env) }).refreshUsage();
      if (reply?.body?.recorded === true && !closed) broadcast();
    } catch { /* no runner: the last readings stay, with their age */ } finally { usageRefresh = false; }
  }

  // The startable harnesses whose default place is a sandbox they cannot use here, each with why.
  function noSandboxHarnesses(project: Json): Record<string, string> {
    if (hosted || startPlaceSetting(env) !== "openshell") return {};
    const sandboxed = startPlaces(project).includes("openshell") ? openshellHarnesses(env) : [];
    return Object.fromEntries(startable(project).flatMap((harness: string) => {
      const reason = sandboxed.includes(harness) ? gateway.down?.reason : noSandboxReason(project.cfg, harness, env);
      return reason ? [[harness, reason]] : [];
    }));
  }

  // Asks the gateway now; every open page follows a changed answer.
  async function checkGateway() {
    const before = gateway.down?.command;
    const down = await gateway.check();
    if (down?.command !== before && !closed) broadcast();
    return down;
  }

  // Start places (folder, worktree, openshell) for the project, cached like startable(). OpenShell stays listed while its gateway is down.
  function startPlaces(project: Json) {
    if (hosted) return [];
    // A runner that was restarting brings OpenShell back within seconds, so a list without it is kept only briefly.
    if (!project.places || Date.now() - project.places.at > (project.places.list.includes("openshell") ? STARTABLE_CACHE_MS : GATEWAY_DOWN_MS)) project.places = { at: Date.now(), list: availablePlaces(project.cfg, env) };
    return project.places.list;
  }

  /** Every project's threads with what their sessions do and wait for, as the closing pass reads them. */
  function closingProjects(): ClosingProject[] {
    const { mode: { mode } } = explainMode(modeRecord([...projects.values()]));
    return [...projects.values()].filter(item => item.threads && !item.failed).map(item => {
      const list = agents(item, lastMessages(item)), runs = listRuns(item.cfg), questions = projectTaskQuestions(item, runs, list);
      const seen = newestSeen(seenFile(item.cfg.stateDir, item.cfg.project));
      return { project: item.cfg.project, root: taskRoot(item), threads: item.threads.list().map((thread: Json) => ({ ...thread, seenAt: seen.get(thread.id) ?? null })),
        agents: sessionCards(item, list, mode, questions), items: projectWaiting(item, runs, list, questions).items, client: item.threads.client, refresh: item.threads.refresh,
        watched: watchedIn(watchFile(stateDir(env)), item.cfg.project), branches: new Map(), folders: new Map(listSessions(item.cfg).map((session: Json) => [session.id, String(session.cwd || "")])),
        liveRuns: new Set(runs.filter((run: Json) => ["running", "suspended"].includes(run.status)).map((run: Json) => String(run.id))) };
    });
  }

  // A project's checkout, for the git reads behind review packets; "" when it is unregistered or missing.
  function taskRoot(project: Json) {
    try { return projectRoot(project.cfg.project, env); } catch { return ""; }
  }

  const canLand = (project: Json) => !hosted && project.tasks && taskRoot(project) === landingCheckout;

  // The review batch, and how many reviews it would open a PR for among these projects.
  function landingField(shown: Json[]) {
    const targets = shown.filter(canLand).map(item => ({ name: item.cfg.project, tasks: item.tasks }));
    return targets.length ? { landing, openable: openableReviews(targets, openedReviews) } : {};
  }

  // The plain-text diff of one build, capped so a huge change cannot exhaust memory or the connection.
  async function diffRange(root: string, base: Json, commit: Json) {
    const { stdout } = await runFile("git", ["diff", ...PLAIN_DIFF, base, commit, "--"],
      { cwd: root, timeout: 10_000, maxBuffer: DIFF_MAX_BYTES }).catch(() => reject(422, "The build diff is unavailable or larger than 4 MiB"));
    return stdout;
  }

  function snapshot({ project, harness, session, scope, thread, activity, board, history: wantHistory, progress: wantProgress, operator }: { project: Json; harness: string; session: string; scope?: string; thread?: string; activity?: boolean; board?: boolean; history?: boolean; progress?: boolean; operator?: string }) {
    // Every other page's stream leaves out pattern.dot, pattern.handoffs, templates, run.handoffs and run.definition.
    const teamsPage = !(scope || thread || activity || board);
    const last = lastMessages(project);
    const list = agents(project, last);
    // A session whose worktree was deleted has no card to answer on, so it does not count as waiting either.
    const waiting = waitingIds(project, placed(list));
    const record = modeRecord([...projects.values()]);
    const { mode: { mode, scope: afkScope }, why } = explainMode(record);
    const { ts: _set, ...away } = record.away ?? DEFAULT_AWAY;
    const afk = { why, away, ...(record.prompt ? { promptAt: record.prompt } : {}) };
    const runs = listRuns(project.cfg);
    const questions = projectTaskQuestions(project, runs, list);
    const own = sessionCards(project, list, mode, questions);
    const cardsById = new Map<string, Json>(own.map((card: Json) => [card.id, card]));
    // Child sessions join their parent's subagents on the agent list only; the cards nest them already (sessionTree).
    const kids = childRuns(own);
    const hidden = hiddenProjects();
    const shown = [...projects.values()].filter(item => !hidden.has(item.cfg.project));
    const factories = factoryProjects(env);
    // Another project's agents and cards, built once per snapshot: each reads that project's whole session registry.
    const otherAgents = new Map<Json, Json>();
    const agentsOf = (item: Json) => otherAgents.get(item) ?? otherAgents.set(item, agents(item, lastMessages(item))).get(item);
    const otherCards = new Map<Json, Json>();
    const otherQuestions = new Map<Json, Json[]>();
    const questionsOf = (item: Json): Json[] => otherQuestions.get(item) ?? otherQuestions.set(item, projectTaskQuestions(item, listRuns(item.cfg), agentsOf(item))).get(item) ?? [];
    const cardsOf = (item: Json) => otherCards.get(item) ?? otherCards.set(item, sessionCards(item, agentsOf(item), mode, questionsOf(item))).get(item);
    // Home covers every project's hub; Sessions only this project. Both ride the same pushed state event.
    const cards = scope === "home" ? shown.flatMap(item => item === project ? own : item.failed ? [] : cardsOf(item))
      : scope === "sessions" ? own : undefined;
    const finished = finishedRuns(project);
    // Each agent's compactions, clears and model switches from the activity in memory; only the compactions view asks (history=1).
    const history = wantHistory ? sessionHistory(activityList(project)) : new Map();
    // What waits per project: the lists the inbox, the bell and the Agenda show, and the count every badge shows.
    const waitingByProject = new Map<Json, { items: Json[]; count: number }>(shown.map(item => [item, item.failed ? { items: [], count: 0 }
      : item === project ? projectWaiting(project, runs, list, questions) : projectWaiting(item, listRuns(item.cfg), agentsOf(item), questionsOf(item))]));
    const attentionByProject = new Map<Json, number>([...waitingByProject].map(([item, { count }]) => [item, count]));
    const waitingItemsOf = (kinds: (kind: string) => boolean) => [...waitingByProject.values()].flatMap(({ items }) => items.filter(item => kinds(item.kind)));
    const attentionTotal = [...attentionByProject.values()].reduce((sum, count) => sum + count, 0);
    // Run requests and previews show in their session's view and in that session's thread, nowhere else.
    const viewed = [...(session ? [session] : []), ...(thread ? project.threads?.list()?.find((item: Json) => item.id === thread)?.sessions || [] : [])];
    // The "Since <time>" card (docs/phone-ui.md): rows built in since.ts, absent until a change comes after the mark.
    const { since, homeNames } = homeSinceField({ shown, project, scope, hosted, stateDir: project.cfg.stateDir, opened: openedReviews, operator: operator ?? "", at: now(), parts: (item: Json) => ({ root: taskRoot(item), threads: item.threads?.list(operator) || [], sessions: item === project ? list : agentsOf(item), landable: canLand(item) }), merged: mergedPrs.rows });
    return {
      project: project.cfg.project, operator: project.operator.peer, mode, ...(afkScope ? { afkScope } : {}), afk, alerts: readAlertLevel(env),
      // Sessions per project as running and inactive, read by the sidebar rows; kept apart from projects. A session
      // whose worktree was deleted has no card, so it is not counted either.
      projectCounts: Object.fromEntries(shown.map(item => [item.cfg.project, sessionCounts(item === project ? own : item.failed ? [] : cardsOf(item))])),
      projectQuiet: Object.fromEntries(shown.map(item => [item.cfg.project, quietCounts(item === project ? own : item.failed ? [] : cardsOf(item))])),
      // Waiting counts per project, present only when above 0; a failed project has no sessions to count.
      attention: attentionTotal,
      projectAttention: attentionByProject.get(project) ?? 0,
      projects: shown.map(item => {
        const count = attentionByProject.get(item) ?? 0;
        return { id: item.cfg.project, ...(item.cfg.root ? { folder: basename(item.cfg.root) } : {}), peers: item.cfg.peers, ...(isProjectPaused(item.cfg) ? { paused: true } : {}), ...(factories.has(item.cfg.project) ? { factory: factoryOn(item.cfg, env) } : {}), ...(count ? { waiting: count } : {}) };
      }),
      ...(hosted ? {} : { factories: Object.fromEntries(shown.map(item => [item.cfg.project, factoryBrief(item.cfg, factories)])) }),
      ...(hosted ? {} : { factoryStatus: factoryStatus(project.cfg, { env, runs, state: shownFactory(project.cfg, factories) }) }),
      // Registered projects marked closed, listed so the sidebar can reopen them.
      closedProjects: closedProjectNames(env).filter(name => !removed.has(name) && (!hosted || projects.has(name))),
      // Projects auto-joined from a session's repo have no projects.json entry, so Close and Delete do not apply.
      autoProjects: shown.map(item => item.cfg.project).filter(name => !readProjectsFile(env).some(entry => entry?.project === name)),
      view: { harness, session, ...(scope ? { scope } : {}) },
      ...runTerminal.snapshot(project.cfg, viewed),
      ...previews.snapshot(project.cfg, viewed),
      harnesses: harnesses(project, placed(list), last),
      // Unfinished subagent runs ride on each agent for the composer's @session/run picker.
      agents: markMoved(list, shown.filter(item => item !== project && !item.failed).map(item => ({ project: item.cfg.project, cards: agentsOf(item) }))).map((agent: Json) => {
        const card = cardsById.get(agent.id);
        const threadTitle = homeNames?.get(agent.id)?.title;
        const subagents = [...(card?.subagents || []), ...(kids.get(agent.id) || [])];
        const owned: Json = agent.peer === "claude" && agent.id === session ? readOwned(project.cfg, agent.session) : null;
        const modelControl = owned?.address === agent.id && ["idle", "running"].includes(owned.status)
          ? { current: owned.model || "", busy: owned.status === "running" } : null;
        const { lastActivityAt, openCallAt, turnStartAt, turnEndAt, afkHold, pending, taskQuestion, team, role } = card || {};
        // The runner's status for a session it holds; the UI offers Stop and End on it.
        const held: Json = owned ?? readOwned(project.cfg, agent.session);
        const runnerStatus = held?.address === agent.id && held.status !== "ended" ? String(held.status) : "";
        // The held session's mode and place, so the Actions menu's /mode lists what the approval card's menu lists.
        const runnerMode = runnerStatus && typeof held.permissionMode === "string" ? { current: held.permissionMode, place: typeof held.place === "string" ? held.place : "folder" } : null;
        const base = { ...agent, ...(agent.id === session ? sessionDetails(project.cfg, agent.id, held, project.threads?.list(), firstPrompts(project).get(agent.id)) : {}), ...(runnerStatus ? { runnerStatus } : {}), ...(runnerMode ? { runnerMode } : {}), ...(runnerStatus && canMove(held) ? { moveFrom: agent.peer + (held.model ? ":" + held.model : "") } : {}), ...(held?.address === agent.id ? savedView(held, Boolean(agent.offlineReason) && !agent.online) : {}), lastActivityAt, openCallAt, turnStartAt, turnEndAt, afkHold, pending, ...(taskQuestion ? { taskQuestion } : {}), ...(team ? { team, role } : {}), ...(subagents.length ? { subagents } : {}), ...(threadTitle ? { threadTitle } : {}),
          ...(finished.has(agent.id) ? { finishedSubagents: finished.get(agent.id) } : {}), ...(modelControl ? { modelControl } : {}) };
        // Context telemetry and instruction files from the session's state file (lib/usage.ts).
        const context = sessionContext(project.cfg, { ...agent, harness: peerOf(agent.id) }, env);
        const withContext = context.tokens !== null || context.files.length ? { ...base, context } : base;
        const withHistory = history.has(agent.id) ? { ...withContext, history: history.get(agent.id) } : withContext;
        return waiting.has(agent.id) ? { ...withHistory, waiting: true } : withHistory;
      }),
      messages: thread ? threadPosts(project, thread, list) : scope === "home" ? [] : messages(project, { harness, session }, list),
      // The project or session chat shows only what came after this (epoch seconds; 0 when never cleared).
      cleared: thread || scope === "home" ? 0 : project.hub.history.cleared(chatKey(project.cfg.project, session)),
      ...(cards ? { sessions: cards } : {}),
      ...(scope === "home" ? {
        ...(!hosted ? { accountUsage: accountUsage(shown.flatMap(item => item.failed ? [] : startable(item))), shipped: shown.flatMap(item => item.failed ? [] :
          shippedSinceCheckIn(item.tasks, item.cfg.project, taskRoot(item))).sort((a, b) => b.at - a.at) } : {}),
        unavailable: shown.filter(item => item.failed).map(item => item.cfg.project),
        ...(since ? { since } : {}),
        // Only the Recent progress view asks (progress=1), so Home's other views skip the scan.
        ...(wantProgress ? { progress: shown.flatMap(item => item.failed ? [] : progressPosts(item))
          .sort((a: Json, b: Json) => b.time - a.time).slice(0, MAX_PROGRESS) } : {}) } : {}),
      // Every scope carries what waits in every shown project, so the bell counts it anywhere.
      decisions: waitingItemsOf(kind => kind !== "TaskQuestion" && kind !== "Review"),
      taskDecisions: waitingItemsOf(kind => kind === "TaskQuestion"),
      reviewDecisions: waitingItemsOf(kind => kind === "Review"),
      ...landingField(scope === "home" ? shown : [project]),
      ...(hosted ? { hosted: true } : {}),
      // A tree other than main serves this UI (`temmo deploy --from`); the header shows a banner.
      ...(hosted ? {} : deployedField(env)),
      updatesPaused: updatesHold?.view(),
      startable: startable(project),
      // This project's threads, and every project's, capped, on every scope: the All projects sidebar and Home list them and count the unread ones.
      ...threadFields(project.cfg.project, project.threads?.list(operator) || [], shown.filter(item => !item.failed).map(item => ({ project: item.cfg.project,
        threads: item.threads?.list(operator) || [], agents: item === project ? own : cardsOf(item), items: waitingByProject.get(item)?.items ?? [] }))),
      // The new-session default (defaults.json startDefault, else cursor on deepseek); the form prefills it when available.
      startDefault: startDefaultSetting(env),
      // Each harness's permission mode for a new host start (permissionDefault, else claudePermissionMode or supervised); the composer's picker opens on it.
      permissionDefaults: permissionView(project.cfg.project, env),
      // The describe-a-team writer (TEMMO_TEAM_AUTHOR_MODEL, else cursor deepseek); the composer prefills it and can override it.
      authorDefault: authorModel(env),
      // Native code mode for new starts (defaults.json codeMode, default on); the composer prefills its toggle.
      codeModeDefault: codeModeDefault(env),
      startPlaces: startPlaces(project),
      // The configured start place (defaults.json startPlace) and the harnesses OpenShell can take; the composer preselects from both.
      startPlace: startPlaces(project).includes(startPlaceSetting(env)) ? startPlaceSetting(env) : "folder",
      openshellHarnesses: startPlaces(project).includes("openshell") ? openshellHarnesses(env) : [],
      hostStarts: hostStartsAllowed(env),
      noSandbox: noSandboxHarnesses(project),
      // Set while OpenShell is installed and its gateway does not answer: the reason and the command that fixes it.
      sandboxDown: startPlaces(project).includes("openshell") ? gateway.down : null,
      teams: Object.entries(hosted ? {} : listTeams(project.cfg, env)).map(([id, members]) => ({ id, members })),
      patterns: hosted ? [] : teamsPage ? patternRows(project.cfg, env) : slimPatterns(patternRows(project.cfg, env)),
      templates: teamsPage ? teamTemplates().map(({ name, text }) => ({ id: name, name, text })) : [],
      runs: teamsPage ? runs.slice(0, 20) : slimRuns(runs.slice(0, 20)),
      tasks: taskBoard(project.tasks, list, runs, project.tasks ? listOwned(project.cfg) : [],
        hosted ? undefined : task => stoppedBuilder(project.cfg.project, task, env),
        project.tasks ? (task, sessions) => builderAssignment(project.cfg.project, task, sessions, env) : undefined,
        hosted ? undefined : { project: project.cfg.project, root: taskRoot(project) }),
    };
  }

  // Listed patterns for the Patterns page; removable marks the project's own patterns and teams (global teams stay in teams.json).
  function patternRows(cfg: Json, env: NodeJS.ProcessEnv) {
    const removable = removableNames(cfg, env);
    return Object.values(listPatterns(cfg, env)).map((entry) => {
      const { name, source, legacy, invalid, description, roles, handoffs } = entry;
      return {
        id: name, name, source, legacy: legacy === true, removable: removable.has(name), ...(invalid ? { invalid } : {}), ...(description ? { description } : {}), roles, handoffs,
        ...(source !== "team" ? { dot: teamTextOf(entry) } : {}), ...(source === "project" ? { editable: true } : {}),
        // A team.dot team: the only kind /team-permission can rewrite.
        ...(entry.file ? { teamFile: true } : {}),
      };
    });
  }

  // One session's activity, or every allowed agent's for the project overview, oldest first.
  function activityList(project: Json, session?: Json, events?: Json) {
    return scopedActivity(project, session, events).map(activityItem);
  }

  function scopedActivity(project: Json, session: Json, events = project.hub.events) {
    const { cfg } = project;
    return events(project.activity).filter((event: Json) => {
      const item = activityItem(event);
      return item && (!cfg.peers.length || cfg.peers.includes(peerOf(item.agent))) && (!session || item.agent === session);
    });
  }

  // Activity travels as deltas: a reset with the full list, then only rows newer than the last one sent.
  function pushActivity(client: Json) {
    if (!client.activity) return;
    const list = scopedActivity(client.project, client.session);
    const at = client.activitySent === undefined ? -1 : list.findIndex((item: Json) => item.id === client.activitySent);
    const reset = at < 0 && !(client.activitySent === "" && list.length === 0);
    const items = reset ? list : list.slice(at + 1);
    if (!reset && !items.length) return;
    client.activitySent = list.at(-1)?.id ?? "";
    for (const item of items) client.send(activityFrame(item));
    client.send(buildEvent(EventType.CUSTOM, { name: ACTIVITY_BATCH, value: { reset } }));
  }

  // A2UI surfaces for the cards on screen: one ACTIVITY_SNAPSHOT per surface whose operations changed since the last push.
  function pushSurfaces(client: Json, current: Json) {
    const entries = [...(current.messages || []), ...(current.sessions || []).flatMap((card: Json) => card.pending || [])];
    const sent = new Map();
    const now = Date.now();
    for (const surface of [...entries.map(entry => surfaceOf(entry, now) || prSurfaceOf(entry, now)), ...runTerminal.surfaces(current, now)]) {
      if (!surface || sent.has(surface.id)) continue;
      const json = JSON.stringify(surface.operations);
      sent.set(surface.id, json);
      if (client.surfaces.get(surface.id) === json) continue;
      client.send(buildEvent(EventType.ACTIVITY_SNAPSHOT, {
        messageId: surface.id, activityType: A2UI_ACTIVITY, content: { a2ui_operations: surface.operations }, replace: true,
      }));
    }
    // Surfaces that left the screen are dropped, so a long connection does not grow the map.
    client.surfaces = sent;
  }

  // Surfaces go before the state frame: a client that stops reading at the state frame must not get frames after it.
  function push(client: Json, views?: Map<string, ReturnType<typeof snapshot>>, built?: ReturnType<typeof snapshot>) {
    if (client.authorized && !client.authorized()) return client.disconnect();
    const key = JSON.stringify([client.project.cfg.project, client.harness, client.session, client.scope, client.thread, client.activity, client.board, client.history, client.progress, client.operator]);
    const current = built ?? views?.get(key) ?? onePass(() => snapshot(client));
    views?.set(key, current);
    client.hasQueuedMessages = Boolean(client.session && current.messages.some(item => item.queued));
    client.hasOpenTasks = current.tasks.tasks.some(task => task.status !== "done");
    client.hasReview = current.tasks.tasks.some(task => task.review && !task.review.decision);
    client.hasRunningJobs = current.agents.some(agent => agent.runningJobs) || current.sessions?.some((agent: Json) => agent.runningJobs);
    pushSurfaces(client, current);
    if (client.rows) pushChanges(client, current);
    else pushState(client, current);
    pushActivity(client);
  }

  // A page that asked for rows=1 gets the full state once, then numbered frames with only what changed since the one before.
  function pushChanges(client: Json, current: Json) {
    const index = indexState(current);
    const changes = client.index && stateChanges(client.index, index, current);
    if (!client.index) client.send(buildEvent(EventType.STATE_SNAPSHOT, { snapshot: current }));
    else if (changes) client.send(buildEvent(EventType.CUSTOM, { name: STATE_CHANGES, value: { frame: ++client.frame, ...changes } }));
    client.index = index;
  }

  function pushState(client: Json, current: Json) {
    const state = JSON.stringify(buildEvent(EventType.STATE_SNAPSHOT, { snapshot: current }));
    if (state !== client.last) {
      if (!client.last && client.legacy) client.write(`event: state\ndata: ${JSON.stringify(current)}\n\n`);
      client.last = state;
      client.write(`data: ${state}\n\n`);
    }
  }

  async function load(client: Json) {
    const { project, harness, session } = client;
    const { hub } = project;
    try {
      const required = [project.status, project.topic];
      if (harness) required.push(inboxOf(project, harness));
      // The thread view reads its channel posts from the thread's own topic (docs/threads.md "Thread channels"); a session's direct chat does not.
      for (const id of new Set([client.thread].filter(Boolean))) {
        const topic = threadTopic(project.cfg.project, id);
        // The hub keeps a topic's subscription only while it is known, so a new post reaches the open view.
        known.add(topic);
        required.push(topic);
      }
      // Project and session chats need activity for typed prompts in their first snapshot.
      const activity = hub.open(project.activity, { tailBytes: ACTIVITY_TAIL_BYTES });
      const needsActivity = client.activity || client.scope || session || !harness;
      if (!needsActivity) activity.catch(() => {});
      // Other inboxes feed last-message times and receipts feed ticks; a failure is tolerated. Opening all at once lets the hub subscribe once.
      const optional = Promise.allSettled([project.receipts, ...project.inboxes.values()].filter(name => !required.includes(name)).map(name => hub.open(name)));
      const opened = await Promise.allSettled([...required.map(name => hub.open(name)), ...(needsActivity ? [activity] : [])]);
      const failed = opened.find(result => result.status === "rejected");
      if (failed && ![project.topic, project.activity, ...project.inboxes.values()].some(name => hub.history.events(name, 1).length)) throw failed.reason;
      await optional;
      // Home needs status, broadcast and activity of every other project; one that fails is listed as unavailable.
      if (client.scope === "home") {
        await Promise.all([...projects.values()].filter(item => item !== project).map(async item => {
          const opened = await Promise.allSettled([item.status, item.topic, item.activity].map(name =>
            item.hub.open(name, name === item.activity ? { tailBytes: ACTIVITY_TAIL_BYTES } : undefined)));
          item.failed = opened.some(result => result.status === "rejected");
        }));
      }
      client.ready = true;
      if (client.scope === "home") void refreshUsage();
      // A long Home or Sessions list paints its active cards before the rest of the registry.
      const built = onePass(() => snapshot(client));
      for (const state of new Set(client.history ? [built] : [firstPage(built), built])) push(client, undefined, state);
    } catch (err: Json) {
      client.send(buildEvent(EventType.CUSTOM, { name: STREAM_ERROR, value: { error: failure(err, "events").message } }));
    }
  }

  function view(url: Json) {
    const project = projectFor(url.searchParams.get("project"));
    const { cfg } = project;
    const session = url.searchParams.get("session") || "";
    let harness = url.searchParams.get("harness") || "";
    if (session) harness = recipient(cfg, session, true);
    else if (harness && (!isValidName(harness) || harness === "all" || harness === "operator" ||
        (cfg.peers.length && !cfg.peers.includes(harness)))) reject(400, "Unknown harness");
    // view=activity adds the activity stream: one session's, or the project overview without a session.
    const mode = url.searchParams.get("view");
    // view=board is the plain project stream without what only Teams draws; Tasks and Pull requests read it.
    // view=home adds every project's session cards; view=sessions this project's.
    const scope = mode === "home" || mode === "sessions" ? mode : "";
    // thread=<id> makes the feed that thread's channel posts (docs/threads.md "Thread view").
    const thread = url.searchParams.get("thread") || "";
    if (thread && !THREAD_ID.test(thread)) reject(400, "Unknown thread");
    return { project, harness: scope === "home" ? "" : harness, session: scope === "home" ? "" : session, activity: mode === "activity", board: mode === "board", legacy: url.searchParams.get("frames") !== "agui", rows: url.searchParams.get("frames") === "agui" && url.searchParams.get("rows") === "1", scope, thread, history: url.searchParams.get("history") === "1", progress: scope === "home" && url.searchParams.get("progress") === "1" };
  }

  // GET /api/land: the open PRs into main with their checks, and the last deploy result.
  async function landApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Landing is unavailable in hosted mode");
      return json(200, { prs: await land.list(), deploy: await land.lastDeploy(env) });
    } catch (err: Json) {
      return json(err.status || 502, { error: err.message });
    }
  }

  // Every project's task store: a PR's linked build review gives its approval and risk.
  const allTasks = (): TaskLike[] => [...projects.values()].flatMap((project: Json) => (project.tasks ? project.tasks.list() : []));

  // The task whose build review was accepted at headSha, with the backend that holds it.
  const taskReviewedAt = (headSha: string) => {
    for (const project of projects.values()) {
      const task = project.tasks?.list().find((t: Json) => t.review?.commit === headSha);
      if (task) return { tasks: project.tasks, task };
    }
    return null;
  };

  // The high-risk ask a PR at headSha gets: the hold that blocks its reviewed task, and the operator's answer to that ask.
  const mergeGateAt = (number: number, headSha: string) => {
    const linked = taskReviewedAt(headSha);
    const answered = linked ? heldAnswer(linked.task, number, headSha) : null;
    return { operatorMerge: answered === "merge", book: linked?.tasks ? { tasks: linked.tasks, id: linked.task.id, by: "land" } : undefined, hold: linked && answered === null ? mergeHold(linked.tasks, linked.task.id, headSha, number) : undefined };
  };

  // A project's checkout and the tasks that can approve its PRs; the host checkout takes every project's reviews.
  const prProject = (project: Json): PrProject => {
    const cwd = taskRoot(project);
    return { project: project.cfg.project, cwd, tasks: cwd === landingCheckout ? allTasks() : project.tasks?.list() ?? [] };
  };

  // The checkout and tasks a PR request acts on: the named project's, else the host checkout's.
  const prScope = (name: unknown): Pick<PrProject, "tasks"> & Partial<PrProject> => {
    if (!name) return { tasks: allTasks() };
    const scope = prProject(projectFor(name));
    if (!scope.cwd) reject(409, "The project checkout is unavailable");
    return scope;
  };

  // GET /api/pr-flow: open PRs with their linked task, approval, CI and the forge gate, and whether the flag is on.
  // project=<p> lists that project's repository, all=1 every repository this account can merge into, neither the host checkout's. /api/pr-held answers the last list read.
  async function prFlowApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Landing is unavailable in hosted mode");
      const { pathname, searchParams: query } = new URL(request.url);
      const named = query.get("project"), asked = Date.now(), held = pathname.endsWith("/pr-held");
      const chosen = named ? [projectFor(named)] : query.get("all") === "1" ? [...projects.values()] : null;
      const read = chosen ? await prFlow.projects(onePass(() => chosen.map(prProject)), env, !named, held) : held ? { prs: [], repos: [] } : await prFlow.flow(allTasks(), env);
      const flow = held ? read : factorySteps.remember(read, asked);
      return json(200, { ...flow, enabled: forgeEnabled(env) });
    } catch (err: Json) {
      return json(err.status || 502, { error: err.message });
    }
  }

  // GET /api/pr-flow/diff?number=N&project=<p>: one PR's files with their changed lines (read-only).
  async function prDiffApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Landing is unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const number = Number(query.get("number"));
      if (!Number.isInteger(number) || number < 1) reject(400, "Give the PR number");
      return json(200, await prFlow.diff(number, prScope(query.get("project")).cwd));
    } catch (err: Json) {
      return json(err.status || 502, { error: err.message });
    }
  }

  // The signed-in GitHub user, or a 401 while sign-in is on; null while it is off.
  function caller(request: Request) {
    if (!auth || isOwnRequest(request)) return null;
    return auth.user(request) || reject(401, "Sign in with GitHub");
  }

  // /api/auth/<step>; without github.json only "me" answers, saying sign-in is off.
  async function authApi(request: Request, step: Json) {
    if (auth) return auth.route(request, step);
    return step === "me" ? json(200, { enabled: false, user: null }) : json(404, { error: "GitHub sign-in is not configured" });
  }

  function events(request: Request) {
    let selected;
    try {
      caller(request);
      selected = view(new URL(request.url));
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
    let client: Json;
    let keepalive: NodeJS.Timeout | undefined;
    const close = () => {
      clearInterval(keepalive);
      clients.delete(client);
    };
    const body = new ReadableStream({
      start(controller) {
        client = {
          ...selected, ready: false, last: "", index: null, frame: 0, surfaces: new Map(), operator: auth?.user(request)?.login || "operator",
          ...(hosted ? {
            authorized: () => Boolean((auth as Auth).user(request)),
            disconnect() { if (clients.has(client)) client.end(); },
          } : {}),
          end() {
            close();
            try { controller.close(); } catch { /* already closed or cancelled */ }
          },
          send(event: Json) { this.write(`data: ${JSON.stringify(event)}\n\n`); },
          write(text: Json) {
            try { controller.enqueue(encoder.encode(text)); } catch { close(); }
          },
        };
        clients.add(client);
        keepalive = setInterval(() => {
          if (client.authorized && !client.authorized()) return client.disconnect();
          client.write(": keepalive\n\n");
          if (client.scope === "home") void refreshUsage();
          // A process can exit without a task or job registry write, and a build review shows a branch that can move.
          // Home also picks up merges that move origin/main without changing a task.
          // A local delivery claim can complete without a receipt or registry update.
          if (client.ready && (client.hasQueuedMessages || client.hasRunningJobs || client.hasOpenTasks || client.hasReview || (!hosted && client.scope === "home")) && clients.has(client)) push(client);
          // Names the newest frame, so a page that missed it reconnects now instead of at the next change.
          if (client.index && clients.has(client)) client.send(buildEvent(EventType.CUSTOM, { name: STATE_FRAME, value: { frame: client.frame } }));
        }, KEEPALIVE_MS);
        keepalive.unref?.();
        // An aborted request also ends the body, so a reader of the stream sees it finish instead of waiting forever.
        request.signal?.addEventListener("abort", () => {
          close();
          try { controller.close(); } catch { /* already closed or cancelled */ }
        }, { once: true });
        void load(client);
      },
      cancel: close,
    });
    // Next gzips this stream and flushes each write; "no-transform" here would turn that off.
    // Closing the connection with the stream lets the server stop at once: Node keeps an idle one for about 6 s.
    return new Response(body, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "Connection": "close", "X-Accel-Buffering": "no" },
    });
  }

  // The thread a session's messages belong to; the newest one when it moved between threads.
  function threadsBySession(project: Json): Map<string, Json> {
    const found = new Map<string, Json>();
    for (const thread of [...project.threads?.list() ?? []].sort((a: Json, b: Json) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))) {
      for (const session of thread.sessions || []) found.set(session, thread);
    }
    return found;
  }

  /** Messages matching the typed words across every open project, newest first, each with the thread it opens. */
  async function searchMessages(input: Json, signal: AbortSignal) {
    if (typeof input.query !== "string" || input.query.length > 200) reject(400, "Invalid search query");
    const hidden = hiddenProjects();
    const shown = [...projects.values()].filter(project => !hidden.has(project.cfg.project));
    // The bus can hang for seconds per thread, so the index answers now and the posts fetched here show in the next search.
    void postArchive.pass();
    const answers = await Promise.all([...searches].map(([hub, search]) => {
      const names = shown.filter(project => project.hub === hub).map(project => project.cfg.project);
      return names.length ? search.search(input.query, names, signal) : { hits: [], more: false, pending: 0 };
    }));
    const bySession = new Map(shown.map(project => [project.cfg.project, threadsBySession(project)]));
    const hits = answers.flatMap(answer => answer.hits).sort((a, b) => b.time - a.time).map(({ thread, ...hit }) => {
      const owner = thread ? projects.get(hit.project).threads?.list().find((item: Json) => item.id === thread) : bySession.get(hit.project)?.get(hit.session);
      const id = thread || owner?.id;
      return { ...hit, thread: id ? { id, title: owner?.title || "" } : null };
    });
    return json(200, { hits, more: answers.some(answer => answer.more), pending: answers.reduce((sum, answer) => sum + answer.pending, 0) });
  }

  /** The stored messages around one, whatever the live window holds or a clear hides. */
  async function messagesAround(input: Json) {
    const project = projectFor(input.project);
    if (hiddenProjects().has(project.cfg.project)) reject(404, "Project is closed");
    const { at, thread = "", session = "" } = input;
    if (typeof at !== "string" || !EVENT_ID.test(at)) reject(400, "Invalid message");
    if (thread !== "" && !(typeof thread === "string" && THREAD_ID.test(thread))) reject(400, "Invalid thread");
    if (session !== "" && !(typeof session === "string" && PARENT.test(session))) reject(400, "Invalid session");
    const sessions = thread ? project.threads?.list().find((item: Json) => item.id === thread)?.sessions || [] : session ? [session] : [];
    const { messages: found } = await (searches.get(project.hub) as ReturnType<typeof createSearch>).around({ project: project.cfg.project, at, thread, sessions });
    if (!found.some(item => item.id === at)) reject(404, "That message is no longer in the history");
    return json(200, { messages: found });
  }

  // The archive endpoint remains usable while transport is down.
  async function history(request: Request, by: string | undefined, body: Json) {
    const { project, harness, session } = view(new URL(request.url));
    if (typeof body.query !== "string" || body.query.length > 200) reject(400, "Invalid search query");
    if (hiddenProjects().has(project.cfg.project)) reject(404, "Project is closed");
    const store = project.hub.history;
    const conversation = JSON.stringify([project.cfg.project, harness, session]);
    const reader = by?.toLowerCase() || "";
    const sequences = new Map();
    const stored = await chatEvents(readers.get(project.hub) as HistoryReader, project, { harness, session }, {
      peers: rows => rows.map(activityItem).filter(Boolean).map(item => peerOf(item.agent)), inbox: peer => inboxOf(project, peer), replyOf: event => entry(event)?.replyOf });
    const events = (topic: string) => { const rows = stored(topic); for (const row of rows) sequences.set(row.id, row.sequence); return rows; };
    const list = messages(project, { harness, session }, agents(project, lastMessages(project)), { events, archived: true });
    const incoming = new Map(list.filter(item => item.from !== "operator" && !item.system && item.kind !== "Reply")
      .map(item => [item.id, sequences.get(item.id)]));
    const query = body.query.trim().toLowerCase();
    const matches = list.filter(item => !query || [item.body, item.sender, item.attachment?.name]
      .some(value => typeof value === "string" && value.toLowerCase().includes(query)));
    const before = body.before === undefined ? matches.length : matches.findIndex(item => item.id === body.before);
    if (before < 0) reject(400, "Unknown history cursor");
    if (body.read !== undefined) {
      const sequence = incoming.get(body.read);
      if (!sequence) reject(400, "Unknown message");
      store.mark(conversation, reader, sequence);
    }
    const position = store.position(conversation, reader);
    let unread = 0;
    let newest = 0;
    let latest;
    for (const [id, sequence] of incoming) {
      if (sequence > position) unread++;
      if (sequence > newest) {
        newest = sequence;
        latest = id;
      }
    }
    const page = matches.slice(Math.max(0, before - 50), before).reverse();
    return json(200, { messages: page, next: before > 50 ? page.at(-1).id : null, unread, latest });
  }

  const diffCache = createDiffCache();

  /**
   * The submitted build's changes as plain text, read from the project checkout for the packet named in the query.
   * The commit and base come from the stored packet, never the request, so a URL cannot ask for an arbitrary diff.
   */
  async function reviewDiff(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Build reviews are unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const project = projectFor(query.get("project"));
      const id = query.get("id");
      const task = project.tasks && typeof id === "string" ? project.tasks.list().find((item: Json) => item.id === id) : undefined;
      const review = task?.review;
      if (!review || review.submission !== query.get("submission")) reject(404, "Review packet unavailable");
      const root = taskRoot(project);
      if (!root) reject(409, "The project checkout is unavailable");
      const diff = await diffRange(root, review.base, review.commit);
      return new Response(diff, { headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      } });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  /**
   * A thread's changes as plain text: its worktree against the merge-base with its base ref, uncommitted edits and
   * untracked files included. Cached on the worktree's HEAD, index and the viewer's activity revision (thread-diff.ts);
   * fresh=1 recomputes. Headers name the commit, the base ref and when git last ran.
   * With session and turn, one recorded turn's changes instead; list=turns names that session's turns.
   * The worktree must be one git lists for the project checkout, so a stored path cannot point the diff elsewhere.
   */
  async function threadDiff(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Thread diffs are unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const project = projectFor(query.get("project"));
      const id = query.get("thread") ?? "";
      if (!THREAD_ID.test(id)) reject(400, "Invalid thread id");
      const thread = project.threads?.list().find((item: Json) => item.id === id);
      if (!thread) reject(404, "Thread unavailable");
      const root = taskRoot(project);
      if (!root) reject(409, "The project checkout is unavailable");
      const gitFile = findExecutable("git", env.PATH);
      if (!gitFile) reject(409, "git is not installed");
      const tree = thread.worktree || root;
      const address = query.get("session") ?? "";
      if (address && !thread.sessions?.includes(address)) reject(404, "The session is not in this thread");
      const turns: TurnRecord[] = address ? readTurns(project.cfg, address) : [];
      if (query.get("list") === "turns") return json(200, { turns: turnRows(turns) });
      const picked = query.get("turn");
      const turn = picked ? turns.find(item => item.id === picked) : undefined;
      if (picked && !turn) reject(404, "This turn is not recorded");
      const row = turn && turnRows(turns).find(item => item.id === turn.id);
      if (row?.state === "unrecorded") reject(409, `No diff for this turn: ${row.reason}`);
      const cwd = turn?.root ?? tree;
      const found = await worktreeStamp(cwd);
      const revision = query.get("rev") ?? "";
      const { diff, cached } = await diffCache.get(diffKey(cwd, found?.stamp, turn ? `${address} ${turn.id} ${turn.end?.tree ?? ""} ${revision}` : revision),
        () => turn ? readTurnDiff({ gitFile, env, root, tree, baseRef: thread.baseRef, scope: project.cfg, address, turn: turn as TurnRecord & { start: TurnSnapshot } })
          : readThreadDiff({ gitFile, env, root, tree, baseRef: thread.baseRef, head: found?.head || "" }), query.get("fresh") === "1");
      return new Response(diff.text, { headers: {
        "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
        "X-Diff-Head": diff.head, "X-Diff-Base": diff.base, "X-Diff-At": String(diff.at), "X-Diff-Cache": cached ? "hit" : "miss",
        ...(diff.caveats?.length ? { "X-Diff-Caveats": diff.caveats.join(",") } : {}),
      } });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // A thread's PR comments: its open PRs, the checkout gh runs in and the record of what was sent.
  function commentsScope(name: unknown, id: unknown) {
    if (hosted) reject(403, "Review comments are unavailable in hosted mode");
    const project = projectFor(name);
    if (typeof id !== "string" || !THREAD_ID.test(id)) reject(400, "Invalid thread id");
    const thread = project.threads?.list().find((item: Json) => item.id === id);
    if (!thread) reject(404, "Thread unavailable");
    const cwd = taskRoot(project);
    if (!cwd) reject(409, "The project checkout is unavailable");
    const file = findExecutable("gh", env.PATH);
    if (!file) reject(409, "gh, the GitHub command line, is not installed on this machine");
    return { project, thread, prs: openPrs(thread), where: { file, cwd, env }, comments: prComments(join(project.cfg.stateDir, project.cfg.project, SENT_FILE)) };
  }

  // GET: the unresolved review comments of a thread's open PRs. Read from GitHub on each request; nothing polls it.
  async function prCommentsApi(request: Request) {
    try {
      caller(request);
      const query = new URL(request.url).searchParams;
      const { comments, where, prs } = commentsScope(query.get("project"), query.get("thread"));
      return json(200, { prs: await comments.list(where, prs) });
    } catch (err: Json) {
      return json(err.status || 502, { error: err.message });
    }
  }

  // Sends the comments the operator picked to one session of the PR's thread. Nothing in a comment is read as a tag, so it starts and redirects nothing.
  async function sendPrComments(input: Json, by: string | undefined) {
    const { project, thread, prs, where, comments } = commentsScope(input.project, input.thread);
    const { target, number, note, sendAnyway } = input;
    recipient(project.cfg, target, true);
    if (!isPicks(input.comments) || typeof note !== "string" || (sendAnyway !== undefined && typeof sendAnyway !== "boolean")) reject(400, "Pick the comments to send");
    if (!thread.sessions?.includes(target)) reject(409, "That session is not in this thread");
    const pr = prs.find((item) => item.number === number);
    if (!pr) reject(409, "That pull request is not open in this thread");
    const composed = await comments.compose(where, pr, input.comments, note).catch((err: Error) => reject(502, err.message));
    if ("changed" in composed) reject(409, "A picked comment was edited, resolved or deleted. Refresh and read it again.");
    if ("over" in composed) reject(400, `The message is ${composed.over} characters too long. Pick fewer comments or shorten the note.`);
    const session = listSessions(project.cfg).find(item => item.id === target);
    if (!sendAnyway && session && await hasDraft(session, { env })) return { sent: false, draftHeld: true };
    try {
      await sendMessage(project.operator, target, composed.text, { onPublished: project.hub.record, operatorThread: true, threadId: thread.id, ...(by ? { by } : {}) });
    } catch (err: Json) {
      if (err.message.includes("-byte wire limit")) reject(400, "The message is too long. Pick fewer comments or shorten the note.");
      throw err;
    }
    const wake = wakeAgent(project, target, session);
    try { comments.mark(input.comments, target); } catch { return { sent: true, wake, unmarked: true }; }
    return { sent: true, wake };
  }

  // Branches or worktrees of the project checkout for the start toolbar, filtered and capped here; "#123" adds that PR's head.
  async function refs(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Branches are unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const project = projectFor(query.get("project"));
      const kind = query.get("kind") ?? "branches";
      if (!REF_KINDS.includes(kind)) reject(400, "kind must be branches or worktrees");
      const q = (query.get("q") ?? "").trim();
      if (q.length > REF_NAME_MAX) reject(400, "The search is too long");
      const root = taskRoot(project);
      if (!root) reject(409, "The project checkout is unavailable");
      const gitFile = findExecutable("git", env.PATH);
      if (!gitFile) reject(409, "git is not installed");
      const run = gitRunner(gitFile, env);
      if (kind === "worktrees") return json(200, await listWorktrees(run, root, { query: q }));
      const ghFile = findExecutable("gh", env.PATH);
      const pr = PR_QUERY.exec(q);
      const listed = await listBranches(run, root, { query: pr ? "" : q });
      return json(200, { ...listed, gh: Boolean(ghFile), pr: ghFile && pr ? await prHead(ghFile, run, root, Number(pr[1]), env) : null });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  async function handle(request: Request, action: Json) {
    try {
      if (request.method !== "POST" || !ACTIONS.includes(action)) reject(404, "Unknown route");
      const by = caller(request)?.login;
      const resendKey = publishKey(request.headers.get(RESEND_KEY_HEADER));
      if (hosted && !HOSTED_ACTIONS.has(action)) reject(403, "This action is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      const contentType = request.headers.get("content-type")?.split(";")[0].trim();
      const upload = action === "send" && contentType === "multipart/form-data";
      if (!upload && contentType !== "application/json") reject(415, "JSON required");
      if (action === "history") return await history(request, by, await payload(request));
      if (action === "search") return await searchMessages(await payload(request), request.signal);
      if (action === "around") return await messagesAround(await payload(request));
      const { input, attachment }: { input: Json; attachment?: Json } = upload ? await imagePayload(request) : { input: await payload(request) };
      const { project: name, paused, target, body, queueAction, question, mode, scope: afkScope, level: alertLevel, id, status: taskStatus, decision, answers, harness, prompt, place, worktree, openshell, base, branch, worktreePath, noSandbox, urgent, sendAnyway, model, startMode, codeMode, permission, permissionMode, team: teamName, members, editTeam, delete: deleteTeamName, replyTo, quote, command, pattern: patternSpec, deletePattern: deletePatternName, copyPattern: copyPatternName, replace: replacePatternName, checkDot, teamDot, teamNew, startPattern, task: patternTask, advanceRun: advanceRunId, switchRun: switchRunId, switchAddress, switchTo, advanceEvent, advanceNote, advanceConfirmation, authorRequest, authorDot, authorScope, authorCurrent, authorTurns, authorHarness, authorModel: authorModelName, authorReplace, forwardedProps, answer: decisionText, asked, commit, submission, note: reviewNote, taskId } = input;
      // Approve and land: the forge provider merges only an approved, green, low-risk head while auto-merge is on (forgeEnabled).
      if (action === "pr-land") {
        const number = input.number;
        const headSha = typeof input.headSha === "string" ? input.headSha : "";
        // direct: merge now, for an operator who does not want to wait for auto-merge. Still refused unless approved
        // and green, and still pinned to the head they read.
        const direct = input.direct === true;
        if (!Number.isInteger(number) || number < 1 || !/^[0-9a-f]{40}$/.test(headSha)) reject(400, "Give the PR number and its head commit");
        const scope = prScope(name);
        let outcome: Json;
        try {
          outcome = await prFlow.approveAndLand(number, headSha, scope.tasks, env, mergeGateAt(number, headSha), direct, scope.cwd);
        } catch (err: Json) {
          reject(err instanceof LandRefused ? 409 : 502, err.message);
        }
        return json(201, { status: outcome.action, detail: outcome.detail });
      }

      // Merges one PR whose checks are green at the head the operator reviewed, then starts deploy detached.
      if (action === "land") {
        const number = input.number;
        const headSha = typeof input.headSha === "string" ? input.headSha : "";
        if (!Number.isInteger(number) || number < 1 || !/^[0-9a-f]{40}$/.test(headSha)) reject(400, "Give the PR number and its head commit");
        // A high-risk PR blocks its reviewed task on the Merge/Hold ask once per head; only the task's Merge answer to
        // the ask held at this head merges it. The request body carries no answer.
        try {
          await land.merge(number, headSha, mergeGateAt(number, headSha));
        } catch (err: Json) {
          reject(err instanceof LandRefused ? 409 : 502, err.message);
        }
        const deploy = await land.startDeploy().then(() => "deploy started", err => "deploy not started: " + err.message);
        return json(201, { status: "Merged", detail: `#${number} merged; ${deploy}` });
      }
      // Pushes a thread's branch and opens its ready-for-review PR into main (or reuses the open one), then attaches the PR to the thread.
      // The optional proof is the commands run and their output; it goes in the PR body.
      if (action === "create-pr") {
        if (hosted) reject(403, "Pull requests are unavailable in hosted mode");
        const project = projectFor(name);
        const id = typeof input.thread === "string" ? input.thread : "";
        if (!THREAD_ID.test(id)) reject(400, "Invalid thread id");
        const thread = project.threads?.list().find((item: Json) => item.id === id);
        if (!thread) reject(404, "Thread unavailable");
        if (!thread.branch || !thread.worktree) reject(409, "This thread has no branch to open a PR from");
        if (input.proof !== undefined && typeof input.proof !== "string") reject(400, "proof must be text");
        let opened: { url: string; created: boolean };
        try {
          opened = await land.open(thread.branch, thread.worktree, input.proof ?? undefined);
        } catch (err: Json) {
          reject(err instanceof LandRefused ? 409 : 502, err.message);
        }
        const number = Number(opened.url.split("/").pop());
        if (!thread.prs?.some((pr: Json) => pr.number === number)) {
          await project.threads.handle({ op: "attach-pr", thread: id, pr: { number, url: opened.url, head: thread.branch, base: "main", state: "open" } });
        }
        return json(201, { status: opened.created ? "PR opened" : "PR exists", detail: opened.url, url: opened.url });
      }
      if (action === "pr-comments") return json(200, await sendPrComments(input, by));
      if (action === "afk" && (input.clear === true || input.away !== undefined)) {
        const { mode: awayMode, scope: awayScope, idle } = input.away ?? {};
        if (input.away !== undefined && (!AWAY_MODES.includes(awayMode) || !isIdleMinutes(idle) || (awayScope !== undefined && (awayMode !== "auto" || !AUTO_SCOPES.includes(awayScope))))) reject(400, "Away needs a mode (on, quiet or auto with its scope) and idle minutes from 1 to 240");
        // Saved first, so the publish carries what the loaded events say and not only what a session on this machine read.
        const cfgs = [...projects.values()].map(item => item.cfg);
        await saveProjectMode(cfgs[0], modeRecord([...projects.values()]));
        const failed = (await publishAfk(cfgs, { clear: input.clear === true, ...(input.away !== undefined ? { away: { mode: awayMode, idle, ...(awayScope ? { scope: awayScope } : {}) } } : {}) }, by ? { by } : {})).filter(r => !r.ok);
        if (failed.length) throw new Error(`Mode publish failed for ${failed.map(r => r.project).join(", ")}`);
        return json(201, { status: input.clear === true ? "AFK follows the terminal" : "Away setting saved", detail: "Sent to " + projects.size + (projects.size === 1 ? " project" : " projects") });
      }
      if (action === "afk") {
        if (!MODES.includes(mode)) reject(400, "Mode must be on, off, quiet or auto");
        if (afkScope !== undefined && (mode !== "auto" || !AUTO_SCOPES.includes(afkScope))) reject(400, "Scope must be " + AUTO_SCOPES.join(", ") + ", with mode auto");
        await setMode([...projects.values()].map(item => item.cfg), mode, by, ...(afkScope ? [afkScope] : []));
        return json(201, { status: "AFK " + mode + (afkScope ? " " + afkScope : ""), detail: "Sent to " + projects.size + (projects.size === 1 ? " project" : " projects") });
      }
      // Close hides a project from the sidebar and Home; Delete drops its registry entry only (repo, worktrees, message history stay).
      if (action === "close" || action === "reopen") {
        setProjectClosed(env, name, action === "close");
        return json(200, { status: action === "close" ? "Closed" : "Reopened", detail: name });
      }
      if (action === "alerts") {
        writeAlertLevel(env, alertLevel);
        // The level rides the state snapshot, so push one: an open tab must show the new level without waiting for
        // some later message to refresh it. Without this, the choice looks lost until the next unrelated event.
        broadcast();
        return json(200, { status: "Alerts " + alertLevel, detail: alertLevel });
      }
      if (action === "delete") {
        removeProject(env, name);
        removed.add(name);
        return json(200, { status: "Deleted", detail: name });
      }
      if (action === "land-reviews") {
        if (landing.running) reject(409, "A review batch is already running");
        const hidden = hiddenProjects();
        const targets = [...projects].filter(([id, item]) =>
          (name === undefined || id === name) && !hidden.has(id) && canLand(item))
          .map(([name, item]) => ({ name, tasks: item.tasks }));
        if (!targets.length) reject(403, "Select a project registered to the PM checkout");
        landing = { running: true, receipts: [] };
        broadcast();
        landReviews(targets, {
          by: by ? `operator:${by}` : "operator",
          async merge(review) {
            const result = await runMergeReview(review, env);
            if (result.opened) openedReviews.add(reviewKey(review));
            return result;
          },
          onReceipt(result) {
            landing.receipts.push(result);
            broadcast();
          },
        }).catch(error => { landing.error = error.message; }).finally(() => {
          landing.running = false;
          landing.finished = true;
          broadcast();
        });
        return json(202, { status: "Landing reviews" });
      }
      const project = projectFor(name);
      const { cfg, operator } = project;
      // Clear hides the project or session chat before now; restore shows it again. Bus messages and the UI cache stay.
      if (action === "clear-history") {
        const session = input.session === undefined ? "" : input.session;
        if (session) recipient(cfg, session, true);
        if (input.restore !== undefined && typeof input.restore !== "boolean") reject(400, "restore must be true or false");
        project.hub.history.clear(chatKey(cfg.project, session), input.restore ? 0 : Date.now() / 1000);
        broadcast();
        return json(200, { status: input.restore ? "Chat restored" : "Chat cleared" });
      }
      if (action === "thread") {
        if (!project.threads) reject(403, "Threads are unavailable here");
        return json(200, await project.threads.handle(input, { operator: by || "operator" }));
      }
      if (action === "project-pause") {
        if (!projects.has(name)) reject(400, "Select a project");
        if (typeof paused !== "boolean") reject(400, "paused must be true or false");
        setProjectPaused(cfg, paused);
        broadcast();
        return json(200, { status: paused ? "New work paused" : "New work resumed" });
      }
      if (action === "factory") {
        if (!projects.has(name)) reject(400, "Select a project");
        const { on, state, plan, held } = input;
        if (on === undefined && (state !== undefined || plan !== undefined || held !== undefined)) {
          if (state !== undefined && !FACTORY_STATES.includes(state)) reject(400, "state must be " + FACTORY_STATES.join(", "));
          if (plan !== undefined && (state ?? shownFactory(cfg).state) === "scheduled" && !plan?.window) reject(400, "Set a window before scheduling the factory");
          if (held !== undefined && typeof held !== "boolean") reject(400, "held must be true or false");
          if (state === "draining" && !shownFactory(cfg).ticks) reject(409, NOTHING_TO_DRAIN);
          try {
            if (plan !== undefined) writeFactoryPlan(cfg, plan);
            if (state !== undefined) setFactoryState(cfg, state as FactoryStateName, env);
            // A hold on new sessions leaves the factory switch alone.
            else if (held !== undefined) setProjectPaused(cfg, held);
          } catch (err: Json) { reject(400, err.message); }
          broadcast();
          return json(200, { status: state ? "Factory " + state : held === undefined ? "Factory limits saved" : held ? "New sessions held" : "New sessions allowed", factory: await sheetStatus(cfg) });
        }
        if (typeof on !== "boolean") reject(400, "on must be true or false");
        setFactoryOn(cfg, on);
        broadcast();
        return json(200, { status: on ? "Factory on" : "Factory off" });
      }
      if (["start", "continue-builder", "recover-builder"].includes(action) && isProjectPaused(cfg)) reject(409, PROJECT_PAUSED);
      if (action === "approve") return json(201, await answerApproval(project, id, { decision, answers }, by, resendKey));
      if (action === "skip") return json(201, await skipDecision(project, { id, taskId, asked }, by));

      // A builder continues on the task's worktree with no place or mode asked of the operator; an ACP agent starts only where both are shown.
      if (["continue-builder", "recover-builder"].includes(action) && acpAgent(harness, env)) reject(400, `${acpAgent(harness, env)?.label} cannot continue a builder; pick a built-in harness`);
      if (action === "continue-builder") {
        if (!startable(project).includes(harness)) reject(400, "Select an available harness");
        const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
          .continueBuilder({ project: name, taskId: id, harness })
          .catch(() => reject(503, "The session runner is unavailable"));
        if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the continuation");
        broadcast();
        return json(201, result.body);
      }
      if (action === "recover-builder") {
        if (!project.tasks || typeof id !== "string") reject(400, "Give the task id");
        try { await recoverBuilder(cfg.project, id, harness, () => listOwned(cfg), env); }
        catch (err: Json) { reject(409, err.message); }
        broadcast();
        return json(201, { status: "Builder started", detail: id });
      }
      if (["request-outcome", "approve-outcome", "accept-outcome"].includes(action)) {
        if (!project.tasks) reject(400, "Select a project with a task store");
        const step = action.split("-")[0];
        if (step === "approve" && isProjectPaused(cfg)) reject(409, PROJECT_PAUSED);
        let outcome;
        try { outcome = await project.tasks.outcome(step, input); }
        catch (err: Json) { reject(step === "request" ? 400 : 409, err.message); }
        broadcast();
        return json(step === "request" ? 201 : 200, { outcome });
      }
      if (action === "move-task") {
        if (!project.tasks || typeof id !== "string" || !STATUSES.includes(taskStatus)) reject(400, "Give a task id and valid status");
        try { await project.tasks.update(id, { status: taskStatus }); }
        catch (err: Json) { reject(400, err.message); }
        broadcast();
        return json(200, { status: "Task moved", detail: id });
      }
      // The operator's verdict on a build: accept finishes the task at that commit, return queues it with a note.
      if (action === "review") {
        if (!project.tasks || typeof id !== "string" || !REVIEW_ACTIONS.includes(decision)) reject(400, "Invalid build review request");
        if (typeof commit !== "string" || typeof submission !== "string") reject(400, "The review packet is missing its commit");
        // The branch tip is read fresh inside decideReview: a stale read could accept a build the branch has left.
        try {
          await project.tasks.decideReview(id, {
            commit, submission, action: decision, note: typeof reviewNote === "string" ? reviewNote.trim() : "",
            by: by ? `operator:${by}` : "operator", root: taskRoot(project),
          });
        } catch (err: Json) { reject(409, err.message); }
        broadcast();
        return json(201, { status: decision === "accept" ? "Build accepted" : "Build returned", detail: id });
      }
      // The next agent run reads the operator's answer from the task store.
      if (action === "decide") {
        if (!project.tasks) reject(400, "This project has no task store");
        const text = typeof decisionText === "string" ? decisionText.trim() : "";
        if (typeof id !== "string" || !text) reject(400, "Give the task id and an answer");
        try {
          await project.tasks.update(id, { answer: { text, by: by ? `operator:${by}` : "operator", asked } });
        } catch (err: Json) { reject(400, err.message); }
        return json(201, { status: "Decided", detail: id });
      }
      // The check-in view counts builds accepted after this moment, and those accepted before it that land later.
      if (action === "shipped-seen") {
        if (!project.tasks) reject(400, "This project has no task store");
        const root = taskRoot(project);
        await project.tasks.markSeen({ by: by ? `operator:${by}` : "operator", ...(root ? { landed: onMain(root) } : {}) });
        broadcast();
        return json(201, { status: "Marked seen" });
      }
      if (action === "home-seen") return json(201, homeSeenAction(project.cfg.stateDir, by, now(), broadcast));
      // AG-UI run input from an A2UI surface: its userAction is the answer, mapped onto the approval or question reply path.
      if (action === "a2ui") {
        const run = runTerminal.answer(cfg, forwardedProps?.a2uiAction?.userAction, by);
        if (run) return json(201, run);
        const pr = prAnswer(forwardedProps?.a2uiAction?.userAction);
        if (pr) return json(201, await openPrRequest(project, pr, by));
        const answer = surfaceAnswer(forwardedProps?.a2uiAction?.userAction);
        if (!answer) reject(400, "Unknown answer");
        return json(201, await answerSurface(project, answer, by, resendKey));
      }
      if (action === "models") return json(200, await models(cfg.stateDir, env, { peers: cfg.peers }));
      // The composer's question before a start: null when the agent has a login or its CLI cannot say.
      if (action === "login") {
        const vars = childEnv(env);
        return json(200, { login: await hasLogin(harness, vars) === false ? loginNeed(harness, { env: vars, model }) : null });
      }
      if (action === "team") {
        if (deleteTeamName) {
          return json(201, deleteTeam(cfg, String(deleteTeamName), env));
        }
        if (!teamName || !Array.isArray(members) || !members.length) reject(400, "Enter a team name and at least one member");
        const modelList = await models(cfg.stateDir, env, { peers: cfg.peers });
        return json(201, await createTeam(cfg, String(teamName), members.map(String), env, modelList));
      }
      if (action === "pattern") {
        // The team editor: checkDot parses team.dot for its live preview (no write); teamDot saves it as the project's team file.
        if (checkDot !== undefined) return json(200, checkTeamText(cfg, String(teamName ?? ""), String(checkDot)));
        if (teamDot !== undefined) {
          const modelList = await models(cfg.stateDir, env, { peers: cfg.peers });
          return json(201, await saveTeamText(cfg, String(teamName ?? ""), String(teamDot), env, modelList, { create: teamNew === true }).catch((error) => reject(400, error.message)));
        }
        if (editTeam === true) {
          if (!teamName || !Array.isArray(members) || !members.length || members.some(member => typeof member !== "string")) {
            reject(400, "Enter a team name and at least one member");
          }
          const modelList = await models(cfg.stateDir, env, { peers: cfg.peers });
          const saved = await createTeam(cfg, String(teamName), members, env, modelList, { edit: true })
            .catch((error) => reject(400, error.message));
          broadcast();
          return json(201, saved);
        }
        if (deletePatternName) return json(201, removePattern(cfg, String(deletePatternName), env));
        // Team author: one writing-agent turn from the operator's chat text, then a save of the DOT it drafted.
        if (authorRequest !== undefined) {
          // The composer picks the writer. An unknown harness or model is refused here, before the process starts.
          const writerHarness = authorHarness ? String(authorHarness) : "";
          const writerModel = authorModelName ? String(authorModelName) : "";
          if (writerHarness && (!(START_HARNESSES as readonly string[]).includes(writerHarness) || !startable(project).includes(writerHarness))) {
            reject(400, "That harness is not available for this project");
          }
          if (writerModel) {
            const forHarness = writerHarness || authorModel(env).harness;
            const listed = await models(cfg.stateDir, env, { peers: cfg.peers });
            if (!(listed as Record<string, string[]>)[forHarness]?.includes(writerModel)) reject(400, "That model is not available for this harness");
          }
          const drafted = await authorTeam(cfg, {
            request: String(authorRequest ?? ""), name: String(teamName ?? ""), scope: String(authorScope ?? "project"),
            current: String(authorCurrent ?? ""), turns: Array.isArray(authorTurns) ? authorTurns : [], peers: cfg.peers, startable: startable(project), env,
            ...(writerHarness ? { harness: writerHarness } : {}), ...(writerModel ? { model: writerModel } : {}),
          }).catch((error) => reject(400, error.message));
          return json(201, drafted);
        }
        if (authorDot !== undefined) {
          // The operator confirmed the name: save the draft, replacing an entry only when authorReplace names it.
          const saved = await saveAuthoredTeam(cfg, {
            name: String(teamName ?? ""), dot: String(authorDot), scope: String(authorScope ?? "project"),
            replace: authorReplace === undefined || authorReplace === null ? "" : String(authorReplace),
            env, models: await models(cfg.stateDir, env, { peers: cfg.peers }),
          }).catch((error) => reject(400, error.message));
          return json(201, saved);
        }
        if (copyPatternName) return json(201, await copyPattern(cfg, String(copyPatternName), env, await models(cfg.stateDir, env, { peers: cfg.peers })).catch((error) => reject(400, error.message)));
        if (startPattern) {
          if (isProjectPaused(cfg)) reject(409, PROJECT_PAUSED);
          const started = await startRun(cfg, String(startPattern), String(patternTask ?? ""), env, { start, models: await models(cfg.stateDir, env, { peers: cfg.peers }) })
            .catch((error) => reject(400, error.message));
          return json(201, started);
        }
        // The run view's Switch model: the live role at switchAddress moves to the switchTo harness:model (switchRunRole).
        if (switchRunId) {
          const switched = await switchRunRole(cfg, String(switchRunId), String(switchAddress ?? ""), String(switchTo ?? ""), env)
            .catch((error) => reject(400, error.message));
          broadcast();
          return json(201, switched);
        }
        // Operator override: the run's active role need not be the caller; the handoff records the operator's login.
        if (advanceRunId) {
          const advanced = await advanceRun(cfg, String(advanceRunId), String(advanceEvent ?? ""), { note: String(advanceNote ?? ""), override: true, confirmation: String(advanceConfirmation ?? ""), by: by ?? "operator", env, start })
            .catch((error) => reject(400, error.message));
          broadcast();
          return json(201, advanced);
        }
        // replace names the pattern the editor opened; a different name in patternSpec renames it.
        const replace = replacePatternName === undefined || replacePatternName === null ? "" : String(replacePatternName);
        return json(201, await savePattern(cfg, patternSpec, { replace }, env, await models(cfg.stateDir, env, { peers: cfg.peers })));
      }
      if (action === "start") {
        if (!startable(project).includes(harness)) reject(400, "That harness is not available for this project");
        // The UI sends worktree / openshell booleans; place is the same choice by name.
        if (worktree === true && openshell === true) reject(400, "Pick a worktree or openshell, not both");
        const named = place ?? (worktree === true ? "worktree" : openshell === true ? "openshell" : undefined);
        if (named !== undefined && !startPlaces(project).includes(named)) reject(400, "That start place is not available for this project");
        // A start in a thread runs in the thread's worktree as a folder start (docs/threads.md).
        const inThread = project.threads ? await project.threads.startIn(input.thread) : null;
        if (inThread && named !== undefined && named !== "folder") reject(400, "A start in a thread runs in the thread's worktree; drop the place");
        if (inThread && codeMode === true) reject(400, "A start in a thread cannot use code mode yet");
        // A start in a thread takes the default place like a tag posted there: OpenShell on the thread's worktree when
        // the project and harness offer it, else a folder start on the host.
        const unnamed = Boolean(inThread) || named === undefined;
        const { place: preferred, reason: noPlace } = unnamed ? await resolveStartPlace(cfg, harness, env, { places: startPlaces(project), check: checkGateway }) : { place: named, reason: "" };
        // noSandbox is the person's "Run on this machine, no sandbox" for this one start.
        if (unnamed && !preferred && noSandbox !== true) reject(409, noSandboxRefusal(noPlace));
        const where = inThread ? (preferred === "openshell" ? "openshell" : "folder") : named ?? (preferred || "folder");
        if (where === "openshell" && !openshellHarnesses(env).includes(harness)) reject(400, `${harness} cannot start in OpenShell yet; pick Folder or Worktree`);
        // A start that names OpenShell is bound to it: noSandbox does not move it to the host.
        const down = !unnamed && where === "openshell" ? await checkGateway() : null;
        if (down) reject(409, gatewayRefusal(down));
        const pick = pickOf({ base, branch, worktreePath });
        const hasPick = Object.keys(pick).length > 0;
        if (hasPick) {
          const root = taskRoot(project);
          if (!root) reject(409, "The project checkout is unavailable");
          const picked = pickRefusal(pick, { where, inThread: Boolean(inThread), mode: startMode }) ?? await pickedWorktree(root, pick, env);
          if (picked.error) reject(400, picked.error);
        }
        const checked = checkPrompt(prompt);
        if (checked.error) reject(400, checked.error);
        const chosen = model === undefined || model === null || model === "" ? undefined : model;
        if (chosen !== undefined && (typeof chosen !== "string" || !(await models(cfg.stateDir, env, { peers: cfg.peers }) as Record<string, string[]>)[harness]?.includes(chosen))) {
          reject(400, "That model is not available for this harness");
        }
        // The dialogue's Agent / Ask / Plan pill; an unnamed mode is the harness's normal, editing one.
        const chosenMode = startMode === undefined || startMode === null || startMode === "" ? "agent" : startMode;
        const agent = acpAgent(harness, env);
        if (typeof chosenMode !== "string" || !(agent ? ["agent"] : startModes(harness)).includes(chosenMode)) reject(400, "That mode is not available for this harness");
        // An ACP agent has no start command line: only the runner opens it.
        if (agent && !(runnerStarts && launch === startSession)) reject(503, `${agent.label} starts only through the session runner, which this server does not use`);
        if (agent && codeMode === true) reject(400, `${agent.label} has no code mode`);
        // A start that named no place would have taken the sandbox: the answer says it runs here instead.
        const hostOnly = unnamed ? hostOnlyAgent(harness, startPlaces(project).includes("openshell"), env) : "";
        if (codeMode !== undefined && codeMode !== null && typeof codeMode !== "boolean") reject(400, "codeMode must be true or false");
        if (harness === "claude" && codeMode === true && (chosenMode !== "agent" || where === "openshell")) {
          reject(400, "Claude code mode requires Agent mode in a folder or worktree");
        }
        // --permission on a start: a Claude permission mode for this launch only (the same check as the runner's).
        const permissionChosen = permission === undefined || permission === null || permission === "" ? undefined : permission;
        if (permissionChosen !== undefined) {
          if (harness !== "claude") reject(400, "permission applies to Claude starts only");
          const named = claudePermissionFor(harness, cfg, env, { sandboxed: where === "openshell", setting: permissionChosen });
          if (named.error) reject(400, named.error);
          if (codeMode === true) reject(400, "A code-mode start runs supervised; drop permission or code mode");
          if (where === "openshell") reject(400, "An OpenShell start runs full-access; drop permission or pick folder or worktree");
        }
        // The composer's permission picker (a runner mode) or the project / global permissionDefault (lib/permission-default.ts).
        const permissionPick = permissionMode === undefined || permissionMode === null || permissionMode === "" ? undefined : permissionMode;
        if (permissionPick !== undefined && permissionChosen !== undefined) reject(400, "Name permission or permissionMode, not both");
        if (permissionPick !== undefined && chosenMode !== "agent") reject(400, "permissionMode applies to Agent starts only");
        if (permissionPick !== undefined && where === "openshell" && permissionPick !== OPENSHELL_PERMISSION) reject(400, "An OpenShell start runs full-access; drop permissionMode or pick folder or worktree");
        const resolved = chosenMode === "agent" && permissionChosen === undefined ? startPermission({ project: name, picked: permissionPick, allowed: hostModes(harness, where, env), place: where, env }) : null;
        if (resolved && "error" in resolved) reject(400, resolved.error);
        const offered = agent && !resolved ? hostModes(harness, where, env) : [];
        // An agent with no supervised mode (registry "asks": false) gets its one mode named; the runner refuses a start with none.
        const granted = resolved && "mode" in resolved ? resolved : offered.length && !offered.includes("supervised") ? { mode: offered[0], requested: offered[0], source: "fallback" as const } : null;
        // The response names the mode the session got, and warns when the harness took a safer one than configured.
        const hostNote = hostOnly ? [`${hostOnly} runs on this machine, not in the sandbox: temmo has no sandbox install for it`] : [];
        const modeNote = (got: unknown) => {
          const warnings = [...(granted && granted.mode !== granted.requested ? [`${harness} has no ${granted.requested}; started ${granted.mode}`] : []), ...hostNote];
          return { ...(granted ? { permissionMode: got ?? granted.mode, permissionSource: granted.source } : {}), ...(warnings.length ? { warning: warnings.join("; ") } : {}) };
        };
        if (now() - lastStartAt < START_GAP_MS) reject(429, "Wait 10 seconds between starts");
        lastStartAt = now();
        const threadTree = inThread?.worktree && inThread.worktree !== taskRoot(project) ? inThread.worktree : "";
        // OpenShell starts are runner-owned (commits land on close), but a configured shared sandbox takes a start that needs no worktree of its own.
        if (launch === startSession && where === "openshell" && (!openshellRunner(env) || threadTree || hasPick)) {
          const result = await runner({ socket: runnerSocket(env), timeoutMs: 300_000 })
            .start({ project: name, harness, prompt: checked.text, place: "openshell", ...(threadTree ? { worktreePath: threadTree } : pick), system: false, ...(chosen !== undefined ? { model: chosen } : {}) })
            .catch(() => reject(503, "The session runner is unavailable"));
          // At a harness or model limit the runner queues the start; the session, and its thread claim, come when it opens.
          if (result.status === 202) return json(202, result.body);
          if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the start");
          await project.threads?.claim(result.body.session, { thread: inThread, prompt: checked.text });
          return json(201, result.body);
        }
        // Codex, Cursor and OpenCode agent starts are runner sessions: the chat and thread show their replies and failures, and Stop works.
        // pi is always a runner session: it has no CLI start argv at all, whatever codeMode says (its adapter ignores it).
        if (runnerStarts && launch === startSession && harness !== "claude" && chosenMode === "agent" && (codeMode !== true || harness === "pi")) {
          const placed = threadTree ? { place: "worktree", worktreePath: threadTree } : { place: where, ...pick };
          const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
            .start({ project: name, harness, prompt: checked.text, ...placed, system: false, ...(granted ? { permissionMode: granted.mode } : {}), ...(chosen !== undefined ? { model: chosen } : {}) })
            .catch(() => reject(503, "The session runner is unavailable"));
          // At a harness or model limit the runner queues the start; the session, and its thread claim, come when it opens.
          if (result.status === 202) return json(202, { ...result.body, ...modeNote(undefined) });
          if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the start");
          await project.threads?.claim(result.body.session, { thread: inThread, prompt: checked.text });
          return json(201, { ...result.body, ...modeNote(result.body.permissionMode) });
        }
        if (launch === startSession && harness === "claude" && codeMode === true) {
          const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
            .start({ project: name, harness, prompt: checked.text, place: where, permissionMode: granted?.mode ?? "supervised", codeMode: true, system: false, ...pick, ...(chosen !== undefined ? { model: chosen } : {}) })
            .catch(() => reject(503, "The session runner is unavailable"));
          // At a harness or model limit the runner queues the start; the session, and its thread claim, come when it opens.
          if (result.status === 202) return json(202, result.body);
          if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the start");
          await project.threads?.claim(result.body.session, { prompt: checked.text });
          return json(201, { ...result.body, ...modeNote(result.body.permissionMode) });
        }
        // A Claude CLI start passes the mode's Claude name; other CLI starts have no runner mode to take.
        const claudeName = harness === "claude" && granted ? claudeNameOf(granted.mode) : undefined;
        const started: Json = await start(cfg, { harness, prompt: checked.text, env, place: where, mode: chosenMode, ...(inThread ? { origin: inThread.worktree } : {}), ...(Object.keys(pick).length ? { pick } : {}), ...(permissionChosen !== undefined ? { claudePermission: permissionChosen } : claudeName ? { claudePermission: claudeName } : {}), ...(chosen !== undefined ? { model: chosen } : {}), ...(typeof codeMode === "boolean" ? { codeMode } : {}) });
        await project.threads?.claim(started.session, { thread: inThread, prompt: checked.text });
        return json(201, { ...started, ...(claudeName && started.status === "started" ? modeNote(undefined) : {}) });
      }
      // A queued message is already on the bus: the urgent marker makes the recipient's next hook poll at once.
      if (action === "nudge") {
        recipient(cfg, target, true);
        markUrgent(operator, target);
        return json(200, { status: "Sending at the agent's next tool call" });
      }
      if (action === "queue") {
        const peer = recipient(cfg, target, true);
        if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) reject(400, "Invalid message ID");
        const registered = listSessions(cfg).find(session => session.id === target);
        if (!registered) reject(409, "Queue actions require a locally registered session");
        const inbox = inboxOf(project, peer);
        await project.hub.open(inbox);
        await project.hub.open(project.receipts);
        const item = entries(project.hub.events, inbox, (item: Json) => item.id === id && item.to === target && queueEntry(item))[0];
        if (!item) reject(404, "Queued message unavailable");
        if (item.by && item.by !== by) reject(403, "Only the sender can change this message");
        if (project.reads.get(id)?.has(target)) reject(409, "The agent already read this message");
        let change: Json;
        if (queueAction === "edit") {
          if (typeof body !== "string" || !body.trim() || body.length > MAX_BODY_CHARS) reject(400, `Enter 1–${MAX_BODY_CHARS} characters`);
          change = { body: body.trim() };
        } else if (queueAction === "cancel") change = { cancelled: true };
        else if (queueAction === "steer") change = { urgent: true };
        else reject(400, "Unknown queue action");
        const session = target.split("#")[1];
        if (!await changeQueuedMessage({ ...cfg, peer, session }, id, change)) reject(409, "This message is no longer available to change");
        changeFollowUp(cfg, target, id, change);
        let outcome = {};
        if (change.urgent) {
          markUrgent(operator, target);
          const wake = wakeAgent(project, target, registered);
          const idleHost = wake.status === "online" && !runnerHeld(cfg, target) && idleUnreachable(registered, { env, cfg });
          outcome = idleHost ? { status: IDLE_UNREAD }
            : wake.status === "online" || wake.status === "queued" ? { status: "Queued for the agent’s next poll" }
            : wake;
          if (runnerHeld(cfg, target)) {
            const text = formatInbox([{ ...item, urgent: true, ts: typeof item.time === "number" ? new Date(item.time * 1000).toISOString() : item.ts }], { session, peer });
            const sent = await runner({ socket: runnerSocket(env) }).sendNow(target, { text, id }).catch(() => reject(503, "The session runner is unavailable"));
            if (![200, 202].includes(sent.status ?? 0)) reject(sent.status ?? 502, sent.body?.error || "The runner refused Send now");
            if (["steered", "interrupted", "sent"].includes(sent.body?.status)) outcome = { status: "Sending now" };
          }
        }
        broadcast();
        return json(200, outcome);
      }
      if (action === "dispose") {
        const answer = await dispose({ cfg, target, confirmed: input.confirmed === true, close: address => runner({ socket: runnerSocket(env) }).close(address), env });
        broadcast(); return json(200, answer);
      }
      // Codex (app-server turn/interrupt) and OpenCode (its API); Claude and Cursor answer unsupported.
      if (action === "interrupt") {
        recipient(cfg, target, true);
        // The runner stops a turn of any harness it holds; outside it, only Codex and OpenCode take an interrupt.
        if (runnerHeld(cfg, target)) {
          const r = await runner({ socket: runnerSocket(env) }).interrupt(target).catch(() => reject(503, "The session runner is unavailable"));
          if (![200, 202].includes(r.status ?? 0)) reject(r.status ?? 502, r.body?.error || "The runner refused the interrupt");
          broadcast();
          return json(200, r.body?.status === "landing" ? { status: "Not stopped", detail: r.body.detail } : { status: "Interrupted", detail: target });
        }
        return json(200, await interrupt(listSessions(cfg).find(item => item.id === target)));
      }
      // End closes a runner-held session for good: its run stops and it takes no more messages.
      if (action === "end") {
        recipient(cfg, target, true);
        if (!runnerHeld(cfg, target)) reject(404, "Only a session the runner holds can be ended here");
        const r = await runner({ socket: runnerSocket(env) }).close(target).catch(() => reject(503, "The session runner is unavailable"));
        if (r.status !== 200) reject(r.status ?? 502, r.body?.error || "The runner refused to end the session");
        broadcast();
        return json(200, { status: "Ended", detail: target });
      }
      // A message starting with / is a command for the session, not chat; support is listed in web/lib/slash-commands.js.
      if (action === "command") {
        if (typeof command !== "string" || command.length > MAX_BODY_CHARS) reject(400, `Enter 1–${MAX_BODY_CHARS} characters`);
        const parsed = parseCommand(command);
        if (!parsed) reject(400, "Commands start with /name");
        // /afk is the sidebar switch typed in any chat: it sets every project's mode, not the session's.
        if (parsed.name === "afk") {
          const [next = "", scope, ...rest] = String(parsed.args ?? "").trim().split(/\s+/);
          if (!MODES.includes(next) || rest.length || (scope !== undefined && (next !== "auto" || !AUTO_SCOPES.includes(scope)))) {
            return json(200, { status: "failed", detail: `Use /afk on, /afk off, /afk quiet or /afk auto [${AUTO_SCOPES.join("|")}].` });
          }
          await setMode([...projects.values()].map(item => item.cfg), next, by, ...(scope ? [scope] : []));
          broadcast();
          return json(200, { status: "succeeded", detail: `AFK ${scope ? `${next} ${scope}` : next} for ${projects.size} ${projects.size === 1 ? "project" : "projects"}.` });
        }
        recipient(cfg, target, true);
        const listed = listSessions(cfg).find(item => item.id === target);
        // An owned session's place decides whether /permission full-access is an OpenShell session's.
        const place = listed ? ownedRecord(cfg, listed.id)?.place : undefined;
        const session = listed && place ? { ...listed, place } : listed;
        // /compact compacts an owned session in place; every other command keeps its control path.
        const compact = parsed.name === "compact"
          ? async (peer: Json) => (await runnerCompact(peer.id, runner, env)) ?? control("compact", peer, { cfg })
          : (peer: Json) => control("compact", peer, { cfg });
        // /permission stores the next-start mode on the session; /team-permission asks the operator before writing team.dot.
        // The runner rewrites its owned record from memory, so a stored value never reaches a runner-owned session's wake.
        const askTeamPermission = (team: Json, mode: Json) => { const { done, ...reply }: { done?: Promise<string>; status: string; detail: string } = requestTeamPermission(cfg, team, mode, { env }); void done; return reply; };
        // /mode changes a runner-owned session's live mode; the runner applies the start checks again.
        const setSessionMode = async (peer: Json, mode: Json) => {
          if (!ownedRecord(cfg, peer.id)) throw new Error("/mode needs a runner-owned session; /permission sets a terminal Claude session's next start");
          const result = await runner({ socket: runnerSocket(env) }).setMode(peer.id, mode).catch(() => { throw new Error("The session runner is unavailable"); });
          if (result.status !== 200) throw new Error(result.body?.error || "The runner refused the mode change");
          broadcast();
          return result.body;
        };
        // /permission takes a runner mode or auto-afk (lib/slash.ts); a terminal Claude session stores Claude's name for it.
        const setPermission = async (peer: Json, mode: Json) => {
          if (!ownedRecord(cfg, peer.id)) {
            if (peer.harness !== "claude") throw new Error(`/permission changes a runner-owned ${peer.harness} session; a terminal one has no stored mode`);
            const claudeName = mode === "auto-afk" ? mode : Object.entries(CLAUDE_CLI_MODES).find(([, runnerMode]) => runnerMode === mode)?.[0];
            return setNextPermission(cfg, { id: peer.id, label: String(peer.id).split("#")[1] ?? "", value: claudeName ?? mode });
          }
          // A runner-owned session changes now; auto-afk resolves as a start would (supervised while AFK is on).
          const resolved = mode === "auto-afk" ? claudePermissionFor("claude", cfg, env, { setting: mode }) : null;
          const live = resolved ? (resolved.flag ? runnerModeOfClaude(resolved.flag) : "supervised") : mode;
          return { live: (await setSessionMode(peer, live)).permissionMode ?? live };
        };
        // /model switches a runner-owned session's model through the runner; a terminal session has no route to its model.
        const setSessionModel = async (peer: Json, model: string) => {
          if (!ownedRecord(cfg, peer.id)) throw new Error(`This ${peer.harness} session runs outside temmo; start it from temmo to switch models`);
          const result = await runner({ socket: runnerSocket(env) }).setModel(peer.id, model).catch(() => { throw new Error("The session runner is unavailable"); });
          if (result.status !== 200) throw new Error(result.body?.error || "The runner refused the model switch");
          broadcast();
          return result.body;
        };
        // The session's own commands (/usage, a skill): only a runner-owned Claude session runs them; elsewhere /name is text.
        const runOwn = async (peer: Json, name: string, args: string) => {
          const result = await runner({ socket: runnerSocket(env) }).runCommand(peer.id, name, args).catch(() => null);
          if (!result) return { status: "failed", detail: "The session runner is unavailable" };
          return result.status === 202 ? result.body : { status: "failed", detail: result.body?.error || `The runner refused /${name}` };
        };
        const own = session?.harness === "claude" && runnerHeld(cfg, target);
        return json(200, await slashCommand(session, parsed, { compact, setPermission, setMode: setSessionMode, setModel: setSessionModel, askTeamPermission, ...(own ? { runOwn } : {}) }));
      }
      // The commands the open session runs itself, for the composer's picker; empty when it runs none.
      if (action === "commands") {
        recipient(cfg, target, true);
        if (!runnerHeld(cfg, target)) return json(200, { commands: [] });
        const result = await runner({ socket: runnerSocket(env) }).sessionCommands(target).catch(() => reject(503, "The session runner is unavailable"));
        if (result.status !== 200) reject(result.status ?? 502, result.body?.error || "The runner listed no commands");
        return json(200, { commands: ownCommands(result.body.commands) });
      }
      if (action === "model") {
        const harness = recipient(cfg, target, true);
        if (harness !== "claude" || !ownedRecord(cfg, target)) reject(404, "Select a runner-owned Claude session");
        const result = await runner({ socket: runnerSocket(env) }).setModel(target, model)
          .catch(() => reject(503, "The session runner is unavailable"));
        if (result.status !== 200) reject(result.status, result.body.error || "The runner refused the model switch");
        broadcast();
        return json(200, result.body);
      }
      // Moves a thread to the switchTo harness:model: the runner opens a new session in its folder and closes this one.
      if (action === "handoff") {
        recipient(cfg, target, true);
        if (!runnerHeld(cfg, target)) reject(404, "Select a session the runner holds");
        const result = await runner({ socket: runnerSocket(env), timeoutMs: HANDOFF_TIMEOUT_MS }).handoff(target, String(switchTo ?? ""))
          .catch((error: Json) => {
            // The runner finishes a move its caller stopped waiting for: the old record names the new session once it has.
            const { status, replacedBy: session } = ownedRecord(cfg, target) ?? {};
            if (session && status === "ended") return { status: 200, body: { status: "moved", session, from: target } };
            return error.code === "ETIMEDOUT" ? null : reject(503, "The session runner is unavailable");
          });
        if (!result) return json(200, { status: "Moving", detail: "The move is still running. The thread follows it when the new session opens; the session's log says so if it fails." });
        if (result.status !== 200) reject(result.status ?? 502, result.body?.error || "The runner refused the move");
        await project.threads?.succeed(target, result.body.session);
        broadcast();
        return json(200, { ...result.body, status: "Moved", detail: result.body.session });
      }
      if (action === "check" || action === "continue") {
        recipient(cfg, target, true);
        const [status, body] = await recoverSession(action, { target, record: ownedRecord(cfg, target), env, runner, reject, succeed: project.threads?.succeed });
        broadcast();
        return json(status, body);
      }
      if (action === "compact" || action === "wake") {
        recipient(cfg, target, true);
        const session = listSessions(cfg).find(item => item.id === target);
        // Wake on a runner-held harness marked offline is its restart.
        if (action === "wake" && runnerHeld(cfg, target) && downReason(ownedRecord(cfg, target))) {
          const r = await runner({ socket: runnerSocket(env) }).restart(target).catch(() => reject(503, "The session runner is unavailable"));
          if (r.status !== 200) reject(r.status ?? 502, r.body?.error || "The runner refused the restart");
          broadcast();
          return json(200, { status: "Restarting", detail: "Queued messages go to the restarted session" });
        }
        // On one waiting for a login it is "Try again": the runner sends the message it kept.
        if (action === "wake" && runnerHeld(cfg, target) && ownedRecord(cfg, target)?.login) {
          const r = await runner({ socket: runnerSocket(env) }).retry(target).catch(() => reject(503, "The session runner is unavailable"));
          if (r.status !== 200) reject(r.status ?? 502, r.body?.error || "The runner refused the retry");
          return json(200, { status: "Trying again" });
        }
        if (action === "wake") return json(200, wakeAgent(project, target, session));
        // The runner owns the harness trigger for a session it started; a terminal session falls back to controls.
        return json(200, (await runnerCompact(target, runner, env)) ?? await control("compact", session, { cfg }));
      }
      if (typeof body !== "string" || (!body.trim() && !attachment) || body.length > MAX_BODY_CHARS) reject(400, `Enter 1–${MAX_BODY_CHARS} characters`);
      if (action === "reply" || question !== undefined) {
        if (attachment) reject(400, "Question replies require text");
        if (typeof question !== "string" || !/^[a-f0-9]{12}$/.test(question) || (target && target !== "all")) reject(400, "Invalid question");
        const reply = `reply ${question} ${body.trim()}`;
        if (body.trim().length > 2000 || Buffer.byteLength(reply) > MESSAGE_MAX_BYTES) reject(400, "Reply exceeds the size limit");
        await decisions.publishReply(project, question, reply, by, { key: resendKey });
        return json(201, { sent: true });
      }
      recipient(cfg, target);
      // A literal post goes to its target alone: tags in the code it quotes start, wake and redirect nothing.
      if (input.literal !== undefined && (typeof input.literal !== "boolean" || !target.includes("#"))) reject(400, "literal must be true or false, for a post to one session");
      const only = action === "send" && input.channel === true ? attemptAddresses(cfg, input.thread) : null, literal = input.literal === true || only !== null;
      const reply = replyTo === undefined || replyTo === null || replyTo === "" ? null : replyQuote(replyTo, body, quote);
      const text = reply?.quoted ? reply.body : body.trim();
      const { tagged, destinations } = messageDestinations(text, target,
        action === "send" && project.tasks && !literal ? () => project.tasks.list() : null);
      const [primary] = destinations;
      // A post tagged only @harness:model starts sessions; it names nobody running, so no running session takes it.
      const startOnly = !attachment && !hosted && action === "send" && !reply?.quoted && destinations.size === 1 && primary === "all"
        && startOnlyMentions(text, cfg.peers, [...Object.keys(listTeams(cfg, env)), ...Object.keys(listPatterns(cfg, env))]);
      const notes: string[] = [];
      let wake, channelSent: Set<string> | null = null, broadcastId: string | undefined;
      const copies: TransportEvent[] = [], noted = (event: TransportEvent) => { project.hub.record(event); copies.push(event); };
      try {
        if (urgent !== undefined && typeof urgent !== "boolean") reject(400, "urgent must be true or false");
        if (!reply?.quoted && replyTo !== undefined && replyTo !== null && replyTo !== ""
          && (typeof replyTo !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(replyTo))) reject(400, "Invalid reply ID");
        for (const to of destinations) recipient(cfg, to);
        if (action === "send") {
          if (sendAnyway !== undefined && typeof sendAnyway !== "boolean") reject(400, "sendAnyway must be true or false");
          if (!hosted && !sendAnyway && [...destinations].some(to => to.includes("#"))) {
            const held = await Promise.all(listSessions(cfg).filter(session => destinations.has(session.id))
              .map(session => hasDraft(session, { env })));
            if (held.some(Boolean)) return json(200, { sent: false, draftHeld: true });
          }
        }
        const sender = action === "send" ? operator : cfg;
        // An operator message sent in a thread carries its id (docs/threads.md).
        const thread = action === "send" && input.thread ? input.thread : undefined;
        if (thread !== undefined && (typeof thread !== "string" || !THREAD_ID.test(thread))) reject(400, "Invalid thread");
        if (input.channel !== undefined && typeof input.channel !== "boolean") reject(400, "channel must be true or false");
        // A composer post in an open thread goes to everyone listening there (docs/threads.md "Thread channels"); #task tags keep their owners.
        if (thread && input.channel === true && !tagged.length) {
          const envelopeReply = reply?.replyTo ? { replyTo: reply.replyTo } : (!reply?.quoted && typeof replyTo === "string" && replyTo ? { replyTo } : {});
          const posted = await sendToThread(operator, `thread:${thread}`, text, { ...(only ? { only } : {}), ...(project.threads?.channels ? { client: project.threads.channels } : {}), onPublished: noted, onPost: project.hub.record, attachment, urgent: urgent === true, ...envelopeReply, ...(by ? { by } : {}) });
          channelSent = new Set(posted.delivered);
          notes.push(`Thread: ${posted.delivered.length} listening`);
          // The session the operator is reading always gets the post, once, even when it muted the thread (docs/threads.md).
          if (!only && readerCopy(target, channelSent)) {
            await sendMessage(operator, target, text, { threadId: thread, channelOf: posted.id, operatorThread: true, onPublished: project.hub.record, attachment, urgent: urgent === true, ...envelopeReply, ...(by ? { by } : {}) });
            channelSent.add(target);
            notes.push("To " + target);
          }
          // Every recipient wakes as a direct message would wake it: offline sessions resume, running ones read it at their next turn.
          const registered = listSessions(cfg);
          for (const to of channelSent) {
            const result = wakeAgent(project, to, registered.find(item => item.id === to));
            if (to === target) wake = result;
          }
        } else for (const to of destinations) {
          const direct = action === "send" && to.includes("#");
          const envelopeReply = reply?.replyTo && (to === target || destinations.size === 1) ? { replyTo: reply.replyTo }
            : (!reply?.quoted && replyTo !== undefined && replyTo !== null && replyTo !== "" && to === target ? { replyTo } : {});
          const published = await sendMessage(sender, to, text, { onPublished: noted, operatorThread: direct, attachment, urgent: urgent === true, ...(startOnly && to === primary ? { startOnly: true } : {}), ...(thread ? { threadId: thread } : {}), ...envelopeReply, ...(by && sender.peer === "operator" ? { by } : {}) });
          if (to === "all" && typeof published?.id === "string") broadcastId = published.id;
          if (direct) {
            const result = wakeAgent(project, to, listSessions(cfg).find(item => item.id === to));
            if (destinations.size === 1) wake = result;
          }
          if (tagged.length) notes.push(to === "all" ? "Project chat" : "To " + to);
        }
        if (action === "send") noteFollowUp(cfg, copies, text, Date.now(), Boolean(attachment));
      } catch (err: Json) {
        if (err.message.includes("-byte wire limit")) reject(400, err.message);
        throw err;
      }
      const confirmed = { sent: true, ...(reply?.quoted ? { quoted: true } : {}), ...(wake ? { wake } : {}) };
      const result = () => notes.length ? { ...confirmed, status: "Sent", detail: notes.join(" · ") } : confirmed;
      if (hosted || literal || action !== "send") return json(201, result());
      const complete = async () => {
        notes.push(...await routeMentions(project, text, primary, by, channelSent ?? destinations, attachment, broadcastId, input.thread));
        return result();
      };
      if (request.headers.get("accept") === SEND_CONFIRMATION) {
        return sentStream(result(), () => complete().catch(error => {
          notes.push("Mention delivery failed: " + failure(error, "mentions").message);
          return result();
        }));
      }
      return json(201, await complete());
    } catch (err: Json) {
      const { status, message } = failure(err, action);
      return json(status, { error: message });
    }
  }

  // GET key, POST/DELETE subscribe, POST test: the browser's push subscription and a test notification.
  async function pushApi(request: Request, action: Json) {
    try {
      caller(request);
      if (!PUSH_ACTIONS.includes(action)) reject(404, "Unknown route");
      if (!notifier) reject(404, "Notifications are not configured");
      if (action === "key") {
        if (request.method !== "GET") reject(405, "Method not allowed");
        return json(200, { publicKey: notifier.publicKey() });
      }
      if (!(action === "subscribe" ? ["POST", "DELETE"] : ["POST"]).includes(request.method)) reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      const { subscription, endpoint } = await payload(request);
      if (action === "subscribe" && request.method === "POST") {
        notifier.subscribe(subscription);
        return json(201, { subscribed: true });
      }
      if (typeof endpoint !== "string" || !endpoint) reject(400, "Endpoint required");
      if (action === "subscribe") return json(200, { removed: notifier.unsubscribe(endpoint) });
      if (!notifier.subscriptions().some((item: Json) => item.endpoint === endpoint)) reject(404, "This browser is not subscribed");
      const result = await notifier.send({ title: "Temmo test", body: "Notifications reach this device.", tag: "test", url: "/", important: false } as Notice, { endpoint });
      return json(result.sent ? 201 : 502, result.sent ? { sent: true } : { error: "The push service did not accept the test" });
    } catch (err: Json) {
      const { status, message } = failure(err, "push/" + action);
      return json(status, { error: message });
    }
  }

  /**
   * Serves an attachment that appears in a loaded project's history; anything else is 404.
   * Images come from chat topics; text/plain comes only from the activity topic (a large tool result).
   * The first request downloads the file into the shared local cache; later ones read it from disk, so
   * each attachment is downloaded once, however many tabs, reloads or devices ask.
   */
  async function file(name: Json, request: Request) {
    if (auth && !(request && auth.user(request))) return json(401, { error: "Sign in with GitHub" });
    const text = TEXT_FILE.test(name);
    if (!text && !FILE_NAME.test(name)) return new Response("Not found", { status: 404 });
    const project = await attachmentOwner([...projects.values()], name, text, item => readers.get(item.hub) as HistoryReader);
    if (!project) return new Response("Not found", { status: 404 });
    let cached = cachedAttachment(project.cfg, name);
    if (!cached) {
      cached = await ensureAttachment(project.cfg, name, { signal: request?.signal })
        .catch(() => null);
    }
    if (!cached) return new Response("Attachment unavailable", { status: 502 });
    const headers = {
      "content-type": cached.type, "cache-control": hosted ? "no-store" : "private, max-age=3600",
      "x-content-type-options": "nosniff", "content-disposition": "inline",
      "content-length": String(cached.size),
      ...(text ? { "content-security-policy": "sandbox; default-src 'none'" } : {}),
    };
    // A HEAD or a conditional request needs no body; send the same headers with no read.
    if (request?.method === "HEAD") return new Response(null, { headers });
    const ifNoneMatch = request?.headers?.get?.("if-none-match");
    const etag = `"${name}-${cached.size}"`;
    if (ifNoneMatch === etag) return new Response(null, { status: 304, headers: { ...headers, etag } });
    return new Response(readAttachmentFile(cached) as Uint8Array<ArrayBuffer>, { headers: { ...headers, etag } });
  }

  // Read-only Harness² lesson library of one project, most-reinforced first per harness; count=1 answers only how many. Sign-in applies as to the event stream.
  function lessons(request: Request) {
    try {
      caller(request);
      const { searchParams: params } = new URL(request.url), { cfg } = projectFor(params.get("project"));
      const library = readProjectLessons(cfg.stateDir, cfg.project);
      const harnesses = Object.keys(library).sort().map((harness) => ({ harness, lessons: rankLessons(library[harness]) }));
      return json(200, params.get("count") ? { project: cfg.project, total: harnesses.reduce((sum, h) => sum + h.lessons.length, 0) } : { project: cfg.project, harnesses });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET: the fallbacks list from defaults.json, in order, for the Settings page. PUT {fallbacks}: replaces only that key, with
  // the checks of the other operator writes (sign-in, not hosted, same origin, JSON), a backup and an atomic write.
  async function fallbacks(request: Request) {
    try {
      caller(request);
      if (request.method === "GET") return json(200, fallbacksView(env));
      if (request.method !== "PUT") reject(405, "Method not allowed");
      if (hosted) reject(403, "Editing defaults.json is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      const { fallbacks: value } = await payload(request);
      const written = writeFallbacks(value, env);
      return json(200, { ...fallbacksView(env), backup: written.backup });
    } catch (err: Json) {
      if (err instanceof ConcurrencyWriteError) return json(err.status, { error: err.message, problems: err.problems });
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET: whether previews are on. PUT {previews}: replaces only that key of defaults.json, with the checks of fallbacks().
  async function previewsApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Previews are unavailable in hosted mode");
      const view = () => ({ previews: previewsEnabled(env), tailnet: previewAddress() !== null });
      if (request.method === "GET") return json(200, view());
      if (request.method !== "PUT") reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      writePreviews((await payload(request)).previews, env);
      previews.sweep();
      return json(200, view());
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET: whether auto-merge is on. PUT {autoMerge}: replaces only that key of defaults.json; refused while the environment decides.
  async function autoMergeApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Auto-merge is unavailable in hosted mode");
      const view = () => ({ autoMerge: forgeEnabled(env), fixed: forgeFixed(env) });
      if (request.method === "GET") return json(200, view());
      if (request.method !== "PUT") reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      if (forgeFixed(env)) reject(409, `${FORGE_FLAG} sets auto-merge on this server`);
      writeAutoMerge((await payload(request)).autoMerge, env);
      return json(200, view());
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET: whether a start with no usable sandbox may run on this machine. PUT {hostStarts}: replaces only that key of defaults.json.
  async function hostStartsApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "This setting is unavailable in hosted mode");
      if (request.method === "GET") return json(200, { hostStarts: hostStartsAllowed(env) });
      if (request.method !== "PUT") reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      writeHostStarts((await payload(request)).hostStarts, env);
      broadcast();
      return json(200, { hostStarts: hostStartsAllowed(env) });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET /api/preview/<id>: the thread's link. DELETE: the operator closes the preview.
  async function previewApi(request: Request, id: string) {
    try {
      caller(request);
      if (hosted || !PREVIEW_ID.test(id)) reject(404, "Unknown preview");
      if (request.method === "GET") return previews.link(id);
      if (request.method !== "DELETE" && request.method !== "POST") reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.method === "POST") return json(200, { preview: await previews.reopen(id) }); else previews.close(id, "You closed it");
      return json(200, { status: "Preview closed" });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  /** A project's factory state as the UI shows it: one that only follows defaults.json and that nothing ticks is Off. */
  function shownFactory(cfg: Json, ticked = factoryProjects(env)): FactoryState {
    const state = factoryState(cfg, env);
    if (state.state === "off" || factorySwitch(cfg) || ticked.has(cfg.project)) return state;
    return { state: "off", ticks: false, starts: false, held: state.held };
  }

  const factoryBrief = (cfg: Json, ticked: Set<string>) => (({ state, held }) => ({ state, held }))(shownFactory(cfg, ticked));
  const factorySteps = createFactorySteps({ sweeping: cfg => shownFactory(cfg).ticks, list: async cfg => prFlow.projects([prProject(projectFor(cfg.project))], env, false), merged: async (cfg, since) => prFlow.merged(taskRoot(projectFor(cfg.project)), since) });

  /** The factory sheet's status; the next tick costs a runner request, so the snapshot leaves it out. */
  async function sheetStatus(cfg: Json) {
    const status = factoryStatus(cfg, { env, state: shownFactory(cfg) });
    return status.ticks ? { ...status, tick: await nextFactoryTick(cfg, { env, socket: runnerSocket(env) }) } : status;
  }

  // GET: the concurrency limits from defaults.json (lib/concurrency.ts) and the starts waiting in the runner's start queue
  // (null when the runner does not answer). PUT {concurrency}: replaces only that key, with the checks of the other
  // operator writes (sign-in, not hosted, same origin, JSON), a backup and an atomic write; merge: true keeps the other limits.
  async function concurrency(request: Request) {
    try {
      caller(request);
      if (request.method === "GET") return json(200, { ...concurrencyView(env), queued: await queuedStarts() });
      if (request.method !== "PUT") reject(405, "Method not allowed");
      if (hosted) reject(403, "Editing defaults.json is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      const { concurrency: value, merge } = await payload(request);
      const written = merge === true ? mergeConcurrency(value, env) : writeConcurrency(value, env);
      return json(200, { ...concurrencyView(env), queued: await queuedStarts(), backup: written.backup });
    } catch (err: Json) {
      if (err instanceof ConcurrencyWriteError) return json(err.status, { error: err.message, problems: err.problems });
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET: the GitHub and local repos the operator can open; POST { github: "owner/name" } or { root }: opens one as a
  // project (clone, projects.json, factory on). The UI and the runner pick the project up on their next refresh.
  async function reposApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Opening repos is unavailable in hosted mode");
      if (request.method === "GET") return json(200, await repoChoices({ env, held: new URL(request.url).searchParams.has("held") }));
      if (request.method !== "POST") reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      const opened = await openRepo(await payload(request), { env });
      // Watch the new project now, so the UI can open it without waiting for the next refresh.
      if (projectsNow) for (const item of projectsNow()) if (item.enabled) addProject(item);
      const status = `Opened ${opened.project}${opened.cloned ? " (cloned)" : ""}. ` + (opened.missionExists ? "The factory starts on its next tick." : `The factory waits for ${opened.mission}.`);
      return json(201, { status, ...opened });
    } catch (err: Json) {
      return json(err instanceof OpenRepoError ? err.status : err.status || 400, { error: err.message });
    }
  }

  // GET ?project=<id>: one project's name, id, clone, remote and default branch; POST { project, name } sets its display
  // name, with the checks of the other operator writes. Hosted mode answers the id alone and refuses the edit.
  async function projectInfoApi(request: Request) {
    try {
      caller(request);
      if (request.method !== "GET" && request.method !== "POST") reject(405, "Method not allowed");
      let id = new URL(request.url).searchParams.get("project") ?? "";
      if (request.method === "POST") {
        assertSameOrigin(request, allowedOrigin);
        if (hosted) reject(403, "Project names are edited on the host machine");
        if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
        const body = await payload(request);
        id = String(body.project ?? "");
        if (!projects.has(id)) reject(404, "Unknown project");
        if (typeof body.name !== "string") reject(400, "name is text");
        setProjectName(env, id, body.name);
      }
      const project = projects.get(id) ?? reject(404, "Unknown project");
      return json(200, hosted ? { id, name: "", hosted: true } : await projectInfo(id, taskRoot(project), env));
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET [?project=<name>]: the permissionDefault settings (defaults.json, each projects.json entry) and what each harness resolves to.
  async function permissionDefaultApi(request: Request) {
    try {
      caller(request);
      if (request.method !== "GET") reject(405, "Method not allowed");
      const named = new URL(request.url).searchParams.get("project");
      if (named !== null && !projects.has(named)) reject(404, "Unknown project");
      const names = named !== null ? [named] : [...projects.keys()];
      const { global, problems } = permissionDefaults("", env);
      return json(200, { key: PERMISSION_DEFAULT_KEY, order: PERMISSION_ORDER, global, problems, projects: names.map((name) => permissionView(name, env)) });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // DELETE ?id=<queued start id>: cancels one waiting start in the runner's start queue, with the checks of the other
  // operator writes; answers the concurrency view with the queue as it is now.
  async function startQueue(request: Request) {
    try {
      caller(request);
      if (request.method !== "DELETE") reject(405, "Method not allowed");
      if (hosted) reject(403, "Cancelling a start is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      const id = new URL(request.url).searchParams.get("id") ?? "";
      if (!/^start-queue-[0-9a-f-]{36}$/.test(id)) reject(400, "Invalid queued start id");
      const result = await runner({ socket: runnerSocket(env) }).cancelQueued(id).catch(() => reject(503, "The session runner is unavailable"));
      if (result.status !== 200) reject(result.status, result.body?.error || "The runner refused the cancel");
      return json(200, { ...concurrencyView(env), queued: await queuedStarts() });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // The runner's waiting starts, oldest first; null when the runner is down or answers otherwise.
  async function queuedStarts(): Promise<Json[] | null> {
    let reply;
    try { reply = await runner({ socket: runnerSocket(env) }).queuedStarts(); } catch { return null; }
    return reply?.status === 200 && Array.isArray(reply.body?.starts) ? reply.body.starts : null;
  }

  // Read-only runner schedules; ?runs=<name> returns that schedule's latest runs. Sign-in applies as to the event stream.
  async function schedules(request: Request) {
    try {
      caller(request);
      const name = new URL(request.url).searchParams.get("runs");
      if (name === null) return json(200, await readSchedules({ socket: runnerSocket(env) }));
      if (!SCHEDULE_NAME.test(name)) reject(400, "Invalid schedule name");
      return json(200, await readScheduleRuns(name, { env, socket: runnerSocket(env) }));
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  let shownMode = "";
  const refreshWork = () => {
    // Going idle at every terminal changes the mode without an event, and must push with no browser open.
    const { mode } = explainMode(modeRecord([...projects.values()]));
    const nowMode = `${mode.mode} ${mode.scope}`;
    if (shownMode && shownMode !== nowMode) broadcast();
    shownMode = nowMode;
    tendTerminalPrompts(mode.mode);
    if (!clients.size) return;
    // Only an open page has the gateway asked; a start asks for itself.
    const askEvery = gateway.down ? GATEWAY_DOWN_MS : GATEWAY_UP_MS;
    if (!hosted && Date.now() - gateway.checkedAt > askEvery && [...projects.values()].some(project => startPlaces(project).includes("openshell"))) void checkGateway();
    void updatesHold?.refresh().then(changed => { if (changed) broadcast(); });
    for (const project of projects.values()) {
      try { cardWork.refresh(project, groupSubagents(activityRows(activityList(project)))); }
      catch { /* a checkout that cannot be read stays off the card */ }
    }
  };
  refreshWork();
  workTimer = setInterval(refreshWork, 1000);
  workTimer.unref?.();

  return {
    env, notifier, auth: authApi,
    events, schedules, lessons, concurrency,
    compare: createCompareApi({ env, now, runner, hosted, caller, projectFor, rootOf: taskRoot, startable, startPlaces, checkGateway, sameOrigin: request => assertSameOrigin(request, allowedOrigin),
      models: ({ cfg }) => models(cfg.stateDir, env, { peers: cfg.peers }), takeGap: () => now() - lastStartAt >= START_GAP_MS && Boolean(lastStartAt = now()) }),
    factoryStatus: (request: Request) => factoryStatusApi(request, { caller, projects, hosted, sheetStatus }),
    factoryHome: (request: Request) => factoryHomeApi(request, { caller, projects, hosted, now: Date.now, steps: factorySteps }),
    permissionDefault: permissionDefaultApi,
    repos: reposApi,
    projectInfo: projectInfoApi,
    fallbacks,
    previews: previewsApi,
    autoMerge: autoMergeApi,
    hostStarts: hostStartsApi,
    preview: previewApi,
    startQueue,
    reviewDiff,
    threadDiff,
    prComments: prCommentsApi,
    refs,
    file,
    handle,
    land: landApi,
    prFlow: prFlowApi,
    prDiff: prDiffApi,
    push: pushApi,
    /** Builds the message index before the first search and keeps it in step. */
    warmSearch() {
      if (hosted) return;
      for (const search of searches.values()) search.start();
      postArchive.start();
      threadClosing.start();
    },
    /** Adds every enabled config not yet watched (auto-joined repos); returns how many were added. */
    refresh(list: Json) {
      return list.filter((item: Json) => item.enabled && addProject(item)).length;
    },
    close() {
      closed = true;
      // Ending each stream lets the HTTP server's close finish: next start waits on open connections at SIGTERM.
      for (const client of [...clients]) {
        client.write = () => {};
        client.end?.();
      }
      clients.clear();
      clearTimeout(pushTimer ?? undefined);
      clearInterval(workTimer ?? undefined);
      for (const project of projects.values()) {
        project.watcher.close();
        project.runWatcher.close();
        project.unwatchTasks();
        project.threads?.close();
      }
      postArchive.close();
      threadClosing.close();
      for (const hub of hubs.values()) hub.close();
      runTerminal.close();
      // A worker still open would write its index into a state directory the caller removes next.
      previews.stop();
      return Promise.all([...searches.values(), ...readers.values()].map(item => item.close())).then(() => {});
    },
  };
}

// Process-wide instance shared by every route bundle; tests may install their own first.
export function ui() {
  if (!shared[INSTANCE]) {
    const auth = createAuth({ dir: configDir(process.env), stateDir: stateDir(process.env), origin: process.env.TEMMO_UI_ORIGIN });
    if (auth?.hosted) {
      shared[INSTANCE] = createHostedUi({
        auth, projects: loadProjects(process.env, { host: "operator" }),
        stateDir: stateDir(process.env), origin: process.env.TEMMO_UI_ORIGIN, createUi,
      });
      return shared[INSTANCE];
    }
    // The UI posts with the operator token, so the bus stamps the operator's messages verified (lib/operator-token.ts).
    const listed = withOperatorToken(loadProjects(process.env, { host: "operator" }));
    const projects: Json[] = listed.length ? listed
      : withOperatorToken([loadConfig(process.env, { cwd: process.env.TEMMO_UI_WORKSPACE || process.cwd(), host: "operator" })]);
    // VAPID subject: the UI's HTTPS origin, or a mailto: placeholder without one.
    const push = createPush({ dir: join(projects[0].stateDir, "push"), subject: process.env.TEMMO_UI_ORIGIN || "mailto:temmo@localhost.invalid" });
    const instance = createUi({ projects, allowedOrigin: process.env.TEMMO_UI_ORIGIN, push, auth, runnerStarts: true,
      projectsNow: () => withOperatorToken(loadProjects(process.env, { host: "operator" })) });
    // Repos that auto-join after start-up appear within one refresh interval.
    setInterval(() => instance.refresh(withOperatorToken(loadProjects(process.env, { host: "operator" }))), REFRESH_MS).unref();
    shared[INSTANCE] = instance;
    instance.warmSearch();
    // Pushes direct messages into Codex, OpenCode and Claude sessions; it stands down while the runner delivers.
    // TEMMO_DISPATCH=off turns it off.
    if (process.env.TEMMO_DISPATCH !== "off") {
      const dispatcher = createDispatcher({ projects: () => loadProjects(process.env, { host: "operator" }).filter(item => item.enabled), skip: runnerUp });
      dispatcher.start();
    }
  }
  return shared[INSTANCE];
}

export function installUi(instance: Json) {
  shared[INSTANCE] = instance;
  return instance;
}
