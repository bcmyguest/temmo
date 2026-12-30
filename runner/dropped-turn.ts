import { setTimeout as delay } from "node:timers/promises";
import { droppedRetryNotice, retryDroppedTurn } from "../lib/turn-retry.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session runtimes are JSON
type Json = any;

export const DROPPED_RETRY_MS = 2000;

/**
 * Waits out a dropped model connection inside the turn's recorded step, and says whether to send the turn again. A Stop
 * or a Close during the wait (stopResend) answers false; a stopping runner throws, as it does in any wait of a turn.
 */
export async function waitToResend(s: Json, done: Json, { builder, patternRun, retries, retryMs, notify }: { builder: boolean; patternRun: boolean; retries: number; retryMs: number; notify: (text: string) => Promise<void> }): Promise<boolean> {
  // A harness that exited (no live handle) or is offline waits for a restart; its failure is reported now.
  if (s.closing || !s.live || s.record.down || !retryDroppedTurn(done, { builder, patternRun, retries })) return false;
  const stop = new AbortController();
  s.resend = stop;
  try {
    await notify(droppedRetryNotice(done.message, retries + 1));
    await delay(retryMs * (retries + 1), undefined, { signal: AbortSignal.any([stop.signal, s.signal]) }).catch(() => {});
    if (s.signal.aborted) throw s.signal.reason;
    return !stop.signal.aborted;
  } finally {
    s.resend = null;
  }
}

/** Calls off a waiting resend; false when none waits. */
export function stopResend(s: Json): boolean {
  s.resend?.abort();
  return Boolean(s.resend);
}
