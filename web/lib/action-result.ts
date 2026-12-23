// Reads what an action's answer means to the operator: done, or failed with what failed, why, and what to do next.
type Json = Record<string, unknown>;
type Outcome = { status?: string; detail?: string; message?: string; reason?: string; why?: string };
export type Failure = { what: string; why: string; next: string; retry: boolean };
export type Read = { ok: true; text: string } | ({ ok: false } & Failure);

// Outcomes the server answers with an HTTP success although nothing was done; true where the same try can still work.
const FAILED = new Map([["failed", true], ["refused", false], ["unsupported", false], ["offline", false]]);
const WHAT = new Map(Object.entries({
  send: "Message not sent", reply: "Answer not sent", approve: "Answer not sent", a2ui: "Answer not sent", decide: "Decision not saved",
  skip: "Question not skipped", queue: "Queued message not changed", thread: "Thread not changed", command: "Command not run", mode: "Permission mode not changed",
  interrupt: "Turn not stopped", end: "Agent not ended", dispose: "Session not disposed", wake: "Session not restarted",
  compact: "Session not compacted", model: "Model not switched", "clear-history": "Chat not changed",
  close: "Project not closed", reopen: "Project not reopened", delete: "Project not deleted",
  "land-reviews": "Reviews not landed", "continue-builder": "Replacement not started", "recover-builder": "Builder not started",
  "move-task": "Task not moved", "shipped-seen": "Builds not marked seen", review: "Review not saved", pattern: "Run not resumed",
  "approve-outcome": "Plan not approved", "accept-outcome": "Outcome not closed", handoff: "Thread not moved", check: "Session not checked", afk: "Away mode not changed", alerts: "Alerts not changed",
}));
const DRAFT = "Your text is kept where you wrote it. Send it again from there.";
// Text waits in its own box, an ending asks first, and a start or an answer may have gone through: none of these gets a Retry.
const ON_CARD = "Answer it again on its card, if the card is still open.";
const STARTING = "It may still be starting. Open the task and check that no session is working on it before you start another.";
const AGAIN = new Map([["send", DRAFT], ["a2ui", ON_CARD], ["approve", ON_CARD], ["continue-builder", STARTING], ["recover-builder", STARTING],
  ["handoff", "The new session may still be opening. Check the thread for it before you move the thread again."],
  ["land-reviews", "Some may already have a pull request. Check the project's pull requests, then open the rest from the same button."], ["command", "Run it again once that is fixed."], ["reply", "Answer it again on its card."],
  ["mode", "Choose the mode again on its card."], ["close", "Close it again from the project's menu."], ["delete", "Delete it again from the project's menu."], ["end", "End it again from the session's menu."], ["dispose", "Dispose it again from the session's menu."]]);
const NO_ANSWER = "Temmo did not answer, so this may or may not have gone through.";

function failure(path: string, why: string, { retry, next }: { retry: boolean; next: string }): Failure {
  const again = AGAIN.get(path);
  return { what: WHAT.get(path) ?? "That did not work", why, next: again && retry ? again : next, retry: retry && !again };
}

/** A thrown api() error; one without a status never got a readable answer. */
export function readError(path: string, error: Error & { status?: number }): Failure {
  const { status } = error;
  if (!status) return failure(path, NO_ANSWER, { retry: true, next: "Check your connection, then retry." });
  if (status >= 500 || status === 429) return failure(path, error.message, { retry: true, next: status === 429 ? "Wait a moment, then retry." : "Retry. If it fails again, check that Temmo's services are running." });
  if (path === "send") return failure(path, error.message, { retry: false, next: DRAFT });
  return failure(path, error.message, { retry: false, next: "Check what this screen shows now before you try something else." });
}

const wordsOf = (outcome: Outcome) => outcome.detail || outcome.message || outcome.reason || outcome.why || "";

/** An answer that arrived. A message the server took is sent, even when its session cannot be woken to read it. */
export function readResult(path: string, result: Json, fallback: string): Read {
  const wake = result.wake as Outcome | undefined;
  if (result.quoted) return { ok: true, text: "Sent · as plain text quoting the original" };
  if (wake && !["online", "queued"].includes(wake.status ?? "")) return { ok: true, text: ["Sent", wordsOf(wake)].filter(Boolean).join(" · ") };
  const outcome = (result.compact ?? result) as Outcome;
  const status = (outcome.status ?? "").toLowerCase();
  // A queued message was changed before its session was woken, so a wake that failed is no failed change.
  const retry = path === "queue" ? undefined : FAILED.get(status);
  if (retry === undefined) return { ok: true, text: [outcome.status, wordsOf(outcome)].filter(Boolean).join(" · ") || fallback };
  const next = status === "failed" ? "Retry, or open the session to see its state."
    : status === "refused" ? "That request is closed. Fix the cause, then ask the agent to send a new one."
    : status === "offline" ? "Restart the session first." : "Retrying will not help. Do it in the session's own terminal.";
  const read = failure(path, wordsOf(outcome) || "Temmo gave no reason.", { retry, next });
  return { ok: false, ...read, ...(status === "refused" ? { what: "Request refused" } : {}) };
}

/** The same action on the same thing; a newer try replaces its older failure. */
export function failureKey(path: string, payload: Json) {
  const { project, target, thread, id, taskId, question, op, forwardedProps } = payload;
  return JSON.stringify([path, project, target, thread, id, taskId, question, op, forwardedProps]);
}

type Tied = Failure & { attempt: { payload: Json; turnEndAt?: number } };

/**
 * A failure as it stands now. A failed stop is tied to its turn: null once that turn ended, and no Retry while its
 * session is out of view, where a retry could stop the turn after it.
 */
export function turnFailure<T extends Tied>(item: T, agents: { id: string; turnEndAt?: number }[]): T | null {
  const { payload, turnEndAt } = item.attempt;
  if (turnEndAt === undefined) return item;
  const agent = agents.find(entry => entry.id === payload.target);
  if (!agent) return { ...item, retry: false, next: "Open the session to see whether its turn still runs." };
  return (agent.turnEndAt ?? 0) > turnEndAt ? null : item;
}
