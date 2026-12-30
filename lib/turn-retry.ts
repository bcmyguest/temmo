/**
 * A turn that ends when the model connection drops — a reset socket, a closed stream, a failed fetch — did no work,
 * so the runner resends the same input a bounded number of times instead of leaving it to the operator. A builder is
 * retried by its supervisor and a pattern role fails over inside its run (failoverMember), so neither is resent here.
 * Pure and import-free, like lib/login-failure.ts, so the check has one definition.
 */

// How many times a dropped turn is resent before the session goes idle for the operator.
export const DROPPED_TURN_RETRIES = 2;

// The words the CLIs and their SDKs say when the connection to the model drops mid-turn.
const DROPPED = /\b(?:ECONNRESET|ECONNABORTED|EPIPE)\b|socket hang up|fetch failed|other side closed|connection (?:error|closed|reset|lost)|premature close|stream (?:was )?(?:closed|terminated|reset)|network (?:error|failure)|error decoding response body|\bterminated\b/i;

/** True when a failed turn's error says the model connection dropped, not that a login is missing, a limit was hit or the model refused. */
export function droppedConnection(message: unknown): boolean {
  return typeof message === "string" && DROPPED.test(message);
}

/** The end of a turn as the runner records it: dropped and cut are the runner's own marks on an errored run. */
export type FinishedTurn = { dropped?: boolean; cut?: boolean } | null | undefined;

/** True when the errored turn should be resent: the connection dropped, the turn was not cut, and no resend of it ran yet. */
export function retryDroppedTurn(finished: FinishedTurn, { builder, patternRun, retries }: { builder: boolean; patternRun: boolean; retries: number }): boolean {
  return Boolean(finished?.dropped) && !finished?.cut && !builder && !patternRun && retries < DROPPED_TURN_RETRIES;
}

/** The notice a resend puts on the bus, naming the attempt and the harness's own reason. */
export function droppedRetryNotice(message: unknown, attempt: number): string {
  const detail = String(message ?? "").trim().slice(0, 200);
  return `model connection dropped; resending the turn (${attempt}/${DROPPED_TURN_RETRIES})${detail ? `: ${detail}` : ""}`;
}