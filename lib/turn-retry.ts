// A turn that ends when the model connection drops (a reset socket, a closed stream, a failed fetch) is sent again a
// bounded number of times. A supervisor retries a builder and a pattern role fails over inside its run, so neither is resent.

export const DROPPED_TURN_RETRIES = 2;

// The words the CLIs and their SDKs say when the connection to the model drops mid-turn.
const DROPPED = /\b(?:ECONNRESET|ECONNABORTED|EPIPE)\b|socket hang up|fetch failed|other side closed|connection (?:error|closed|reset|lost)|premature close|stream (?:was )?(?:closed|terminated|reset)|network (?:error|failure)|error decoding response body|^(?:TypeError: )?terminated$/i;

/** True when a failed turn's error says the model connection dropped, not that the model refused or a login is missing. */
export function droppedConnection(message: unknown): boolean {
  return typeof message === "string" && DROPPED.test(message);
}

export type FinishedTurn = { dropped?: boolean; acted?: boolean; cut?: boolean; message?: string } | null | undefined;

/** True when the errored turn should be sent again. */
export function retryDroppedTurn(finished: FinishedTurn, { builder, patternRun, retries }: { builder: boolean; patternRun: boolean; retries: number }): boolean {
  return Boolean(finished?.dropped) && !finished?.cut && !builder && !patternRun && retries < DROPPED_TURN_RETRIES;
}

/** The notice a resend puts on the bus: the attempt and the harness's own reason. */
export function droppedRetryNotice(message: unknown, attempt: number): string {
  const detail = String(message ?? "").trim().slice(0, 200);
  return `model connection dropped; resending the turn (${attempt}/${DROPPED_TURN_RETRIES})${detail ? `: ${detail}` : ""}`;
}

const CONTINUE = "The connection to the model dropped during your last turn, after you had already run tools. Check what that turn already did, then finish what is left. Do not repeat a step that took effect.";

/** What the next attempt sends: the same input, or, once the turn ran a tool, a request to go on from there. */
export function resendInput<T extends object>(turn: T, finished: FinishedTurn): T | { text: string; messageIds: string[]; system: true } {
  return finished?.acted ? { text: CONTINUE, messageIds: [], system: true } : turn;
}
