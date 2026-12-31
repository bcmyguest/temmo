// The operator's answers to permission requests, questions, runs and builds, from the tap to the server's word on it.
// One entry per exact request: it locks the request on the first tap, so a second tap or another choice is never sent.
import { approvalOutcome, choiceAnswers, surfaceAnswer } from "./a2ui.js";
import { prAnswer, prOutcome } from "./a2ui-pr.js";
import { runAnswer, runOutcome } from "./a2ui-run.js";

// oxlint-disable-next-line typescript/no-explicit-any -- state frames and answers are JSON from the wire
export type Json = any;
export type Kind = "approval" | "question" | "pr" | "run" | "task" | "review" | "suspension";
/** One answer to one request. `choice` names the pressed button, `value` holds what was typed or picked. */
export type Target = { key: string; kind: Kind; id: string; project: string; choice: string; word: string; done: string; said: string; value?: string; answers?: Json; asked?: number; slow?: boolean };
type Phase = "sending" | "accepted" | "closed" | "failed";
/** `unknown` marks a try whose outcome nobody could read, so the next one asks before it sends. */
export type Entry = Pick<Target, "choice" | "word" | "value" | "answers"> & { phase: Phase; text: string; at: number; unknown?: boolean };
/** What the server says about a request: open, or closed with the words for it and whether this answer closed it. */
export type Standing = { open: true } | { open: false; mine: boolean; text: string };
export type Outcome = { ok: boolean; result?: Json; entry?: Entry };
type Tries = { post: (signal: AbortSignal) => Promise<Json>; check: (signal: AbortSignal) => Promise<Standing>; refusal: (result: Json) => { text: string; closed: boolean } | null };

const SEND_MS = 15_000;
// The server opens a pull request, a preview or a run's next step before it answers.
const SLOW_MS = 60_000;
const CHECK_MS = 8_000;
// These say nothing about the request itself: sign in, not allowed, too many tries.
const NOT_ABOUT_IT = new Set([401, 403, 429]);
const SLOW_TOOLS = new Set(["usage_limit", "sandbox_change", "open_preview"]);
const NO_ANSWER = "Temmo did not answer";
const NOT_CONFIRMED = "no answer from Temmo, so it is not confirmed";
const CLOSED = "No longer waiting: already answered, expired or withdrawn";

export const taskKey = (project: string, id: string, asked: unknown) => `task:${project}:${id}:${asked ?? ""}`;
const reviewKey = (project: string, id: string, submission: unknown) => `review:${project}:${id}:${submission ?? ""}`;

/** The key of an item of the waiting list, or "" for one that is answered elsewhere. */
export function itemKey(item: Json): string {
  if (item.kind === "TaskQuestion") return taskKey(item.project, item.taskRow?.id, item.taskRow?.question?.at);
  if (item.kind === "Review") return reviewKey(item.project, item.taskRow?.id, item.taskRow?.review?.submission);
  if (item.kind === "Suspension") return String(item.suspension?.id ?? "");
  return item.kind === "Approval" || item.kind === "Question" ? String(item.key ?? item.question ?? "") : "";
}

const picked = (answers: Json) => Object.values(answers ?? {}).filter(Boolean).join(" · ");

function approvalTarget(project: string, answer: Json, approval: Json): Target {
  const base = { key: answer.id, id: answer.id, project, kind: "approval" as const, slow: SLOW_TOOLS.has(approval?.tool) };
  const { decision } = answer;
  if (decision === "deny") return { ...base, choice: "deny", word: "Denying…", done: "Denied", said: "Denied" };
  if (decision) {
    const done = decision === "always" ? "Allowed for this session" : base.slow || approval?.switchTo ? "Allowed" : "Allowed once";
    return { ...base, choice: decision, word: "Allowing…", done, said: done };
  }
  const answers = answer.answers ?? (approval?.questions ? choiceAnswers(approval.questions, answer.picks, answer.other) : {});
  return { ...base, choice: "submit", word: "Sending…", done: "Answered: " + picked(answers), said: "Answer sent", answers };
}

const questionTarget = (project: string, id: string, body: string): Target =>
  ({ key: id, id, project, kind: "question", choice: "submit", word: "Sending…", done: "Answered: " + body, said: "Answer sent", value: body });

function surfaceTarget(project: string, payload: Json, approvalOf: (id: string) => Json): Target | null {
  const action = payload.forwardedProps?.a2uiAction?.userAction;
  const answer: Json = surfaceAnswer(action);
  if (answer?.kind === "approval") return approvalTarget(project, answer, approvalOf(answer.id));
  if (answer) return questionTarget(project, answer.question, answer.body.trim());
  const pr = prAnswer(action);
  if (pr) {
    const base = { key: pr.id, id: pr.id, project, kind: "pr" as const, slow: true };
    return pr.decision === "create" ? { ...base, choice: "create", word: "Creating…", done: "Pull request opened", said: "Pull request opened" }
      : { ...base, choice: "dismiss", word: "Dismissing…", done: "Dismissed", said: "Dismissed" };
  }
  const run = runAnswer(action);
  if (!run) return null;
  const base = { key: run.id, id: run.id, project, kind: "run" as const };
  return run.decision === "run" ? { ...base, choice: "run", word: "Starting…", done: "Running", said: "Running" }
    : { ...base, choice: "reject", word: "Denying…", done: "Denied", said: "Denied" };
}

/** The request a post answers, or null for any other action. approvalOf finds the shown permission request by its id. */
export function answerTarget(path: string, payload: Json, approvalOf: (id: string) => Json = () => undefined): Target | null {
  const { project = "", id } = payload;
  if (path === "a2ui") return surfaceTarget(project, payload, approvalOf);
  if (path === "approve") return approvalTarget(project, payload, approvalOf(id));
  if (path === "reply" && payload.question) return questionTarget(project, payload.question, payload.body);
  if (path === "decide") return { key: taskKey(project, id, payload.asked), id, project, kind: "task", choice: "submit", word: "Sending…", done: "Answered: " + payload.answer, said: "Answer sent", value: payload.answer, asked: payload.asked };
  if (path === "review") {
    const accept = payload.decision === "accept", done = accept ? "Build accepted" : "Build returned";
    return { key: reviewKey(project, id, payload.submission), id, project, kind: "review", choice: payload.decision, word: accept ? "Accepting…" : "Returning…", done, said: done, value: payload.submission, slow: true };
  }
  if (path === "pattern" && payload.advanceConfirmation) return { key: payload.advanceConfirmation, id: payload.advanceConfirmation, project, kind: "suspension", choice: "resume", word: "Resuming…", done: "Resumed", said: "Resumed", slow: true };
  if (path !== "skip") return null;
  const skip = { project, choice: "skip", word: "Skipping…", done: "Skipped", said: "Skipped" };
  if (payload.taskId) return { ...skip, key: taskKey(project, payload.taskId, payload.asked), id: payload.taskId, kind: "task", asked: payload.asked };
  return { ...skip, key: id, id, kind: approvalOf(id) ? "approval" : "question" };
}

const closed = (text: string, mine: boolean): Standing => ({ open: false, mine, text: mine || !text ? text || CLOSED : "Already closed: " + text });
const expired = (item: Json, now: number) => Boolean(item.expiresAt && item.expiresAt < now);

function approvalStanding(approval: Json, target: Target, now: number): Standing {
  const text = approvalOutcome(approval, now);
  if (!text) return { open: true };
  const mine = target.choice === "skip" ? approval.state === "skipped"
    : target.answers ? JSON.stringify(approval.answers) === JSON.stringify(target.answers) : approval.decision === target.choice;
  if (mine) return closed(target.done, true);
  if (!approval.decision && !approval.answers) return closed(text, false);
  return { open: false, mine: false, text: "Already answered: " + (approval.answers ? picked(approval.answers) : approval.decision === "deny" ? "denied" : "allowed") };
}

function questionStanding(message: Json, target: Target): Standing {
  if (message.answer) return message.answer === target.value ? closed(target.done, true) : { open: false, mine: false, text: "Already answered: " + message.answer };
  return message.skipped ? closed("Skipped", target.choice === "skip") : { open: true };
}

/** How a request stands in a fresh state frame of the server. */
export function standing(data: Json, target: Target, now = Date.now()): Standing {
  const { kind, id } = target;
  if (!Array.isArray(data.decisions)) throw new Error("No state");
  const messages: Json[] = data.messages ?? [];
  if (kind === "approval") {
    const found = messages.find(item => item.approval?.id === id);
    if (found) return approvalStanding(found.approval, target, now);
  }
  if (kind === "question") {
    const found = messages.find(item => item.kind === "Question" && item.question === id);
    if (found) return questionStanding(found, target);
  }
  if (kind === "pr") {
    const pr = messages.find(item => item.createPr?.id === id)?.createPr;
    const text = prOutcome(pr);
    return pr && !text ? { open: true } : closed(text, pr?.state === (target.choice === "create" ? "allowed" : "skipped"));
  }
  if (kind === "run") {
    const run = (data.runRequests ?? []).find((item: Json) => item.id === id);
    if (run?.status === "pending" && run.expiresAt > now) return { open: true };
    const mine = target.choice === "run" ? ["running", "done"].includes(run?.status) : run?.status === "rejected";
    return closed(run ? run.status === "pending" ? "Expired before anyone ran it" : runOutcome(run) : "", mine);
  }
  const waiting = [...(data.decisions ?? []), ...(data.taskDecisions ?? []), ...(data.reviewDecisions ?? [])];
  if (waiting.some(item => itemKey(item) === target.key && !expired(item, now))) return { open: true };
  const task = kind === "task" || kind === "review" ? (data.tasks?.tasks ?? []).find((item: Json) => item.id === id) : null;
  if (kind === "task" && task?.question?.at === target.asked && task.question.answer) {
    const { text } = task.question.answer;
    return text === target.value ? closed(target.done, true) : { open: false, mine: false, text: "Already answered: " + text };
  }
  if (kind === "review" && task?.review?.submission === target.value && task.review.decision) {
    const { action } = task.review.decision;
    return closed(action === "accept" ? "Build accepted" : "Build returned", action === target.choice);
  }
  return closed("", false);
}

const reasonOf = (text: string) => text.trim().replace(/[.!]+$/, "");
const failed = (reason: string) => `Not sent: ${reasonOf(reason)}. Try again.`;

async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error(NO_ANSWER + " in time")); stop.abort(); }, ms); });
  try { return await Promise.race([run(stop.signal), late]); } finally { clearTimeout(timer); }
}

export function createAnswers({ sendMs = SEND_MS, slowMs = SLOW_MS, checkMs = CHECK_MS } = {}) {
  const entries = new Map<string, Entry>();
  const subscribers = new Set<() => void>();
  let version = 0;

  function set(target: Target, phase: Phase, text = "", unknown = false): Entry {
    const { choice, word, value, answers } = target;
    const entry = { choice, word, value, answers, phase, text, unknown, at: Date.now() };
    entries.set(target.key, entry);
    version++;
    for (const notify of subscribers) notify();
    return entry;
  }

  /** Where the request stands after a try that was not accepted; `why` is shown when it is still open. */
  async function settle(target: Target, check: Tries["check"], why: string, status = 0): Promise<Outcome> {
    let now: Standing;
    try { now = await within(checkMs, check); } catch {
      // 409: the server itself said the request is closed.
      if (status === 409) return { ok: false, entry: set(target, "closed", why) };
      const known = status >= 400 && status < 500;
      return { ok: false, entry: set(target, "failed", failed(known ? why : NOT_CONFIRMED), !known) };
    }
    if (now.open) return { ok: false, entry: set(target, "failed", failed(why)) };
    return { ok: now.mine, entry: set(target, now.mine ? "accepted" : "closed", now.text) };
  }

  async function run(target: Target, { post, check, refusal }: Tries, unsure: boolean): Promise<Outcome> {
    if (unsure) {
      try {
        const now = await within(checkMs, check);
        if (!now.open) return { ok: now.mine, entry: set(target, now.mine ? "accepted" : "closed", now.text) };
      } catch { return { ok: false, entry: set(target, "failed", failed(NOT_CONFIRMED), true) }; }
    }
    try {
      const result = await within(target.slow ? slowMs : sendMs, post);
      const refused = refusal(result);
      if (!refused) return { ok: true, result, entry: set(target, "accepted", target.done) };
      return { ok: false, result, entry: set(target, refused.closed ? "closed" : "failed", refused.closed ? "Not done: " + refused.text : failed(refused.text)) };
    } catch (err: Json) {
      const status = err.status ?? 0;
      if (NOT_ABOUT_IT.has(status)) return { ok: false, entry: set(target, "failed", failed(err.message)) };
      return settle(target, check, status || err.message.startsWith(NO_ANSWER) ? err.message : NO_ANSWER, status);
    }
  }

  return {
    subscribe(notify: () => void) { subscribers.add(notify); return () => { subscribers.delete(notify); }; },
    version: () => version,
    get: (key: string) => entries.get(key),
    /** Sends an answer, or returns null when this request is already locked. The lock is set before anything else runs. */
    send(target: Target, tries: Tries): Promise<Outcome> | null {
      const last = entries.get(target.key);
      if (last && last.phase !== "failed") return null;
      set(target, "sending");
      return run(target, tries, Boolean(last?.unknown));
    },
  };
}

/** This page's answers. */
export const answers = createAnswers();
