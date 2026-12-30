// A sandbox landing copies a finished turn's work back to the host worktree, and it can run to its sync limit (10
// minutes, lib/sandbox.ts) with no adapter event on the way. The stall watchdog keys off TEMMO_STALL_MS (30 minutes by
// default) and skips a landing, so a long one says nothing at all: the session looks stuck, and a Stop answers a bare
// idle. This watch gives a landing its own report, and its own answer to a Stop.
import { broadcastTopic } from "../lib/config.ts";
import { publish, sendMessage } from "../lib/messaging.ts";
import { REPORT_PREFIX } from "../lib/spawn.ts";
import { SYNC_TIMEOUT_MS } from "../lib/sandbox.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records and runner state are JSON
type Json = any;

// A landing that has run this long reads as stuck: half of the sync limit its copy is racing.
export const LANDING_WATCH_MS = SYNC_TIMEOUT_MS / 2;

const minutesOf = (ms: number) => {
  const count = Math.max(1, Math.floor(ms / 60_000));
  return `${count} minute${count === 1 ? "" : "s"}`;
};

/** The runner's clock, log and live sessions; the watch posts to the bus itself (lib/messaging.ts). */
export type LandingWatchSeams = {
  now: () => number;
  log: (line: string) => void;
  sessions: () => Json[];
};

export function createLandingWatch({ now, log, sessions }: LandingWatchSeams) {
  // How long this session's landing has been running, and 0 while the record does not say when it began.
  const running = (s: Json) => (s.landing && s.landingAt ? Math.max(0, now() - s.landingAt) : 0);
  // One word per landing, however long the pump runs over it.
  const due = (s: Json) => running(s) > LANDING_WATCH_MS && s.landingNoticedAt !== s.landingAt;
  const note = (s: Json) => `${s.record.address} has been landing its turn for ${minutesOf(running(s))}; its work is copying back from the sandbox, which can take up to ${minutesOf(SYNC_TIMEOUT_MS)}.`;

  /** Reports every landing past the watch once: to its parent when it has one, else to the project's channel. */
  function sweep() {
    for (const s of sessions()) {
      if (!due(s) || s.closing || s.ending || s.handoff || s.record.status === "ended") continue;
      s.landingNoticedAt = s.landingAt;
      const text = s.record.parent ? `${REPORT_PREFIX} ${note(s)}` : `${note(s)} A landing cannot be stopped; it ends when the copy does.`;
      const sent = s.record.parent
        ? sendMessage(s.cfg, s.record.parent, text)
        : publish(s.cfg, broadcastTopic(s.cfg.project), text, { title: "temmo: landing" });
      void sent.catch((error: Json) => log(`landing notice failed: ${error.message}`));
    }
  }

  /** What a Stop learns about a landing past the watch, and nothing for a young one, where a bare idle still fits. */
  function answer(s: Json) {
    if (running(s) <= LANDING_WATCH_MS) return undefined;
    return { status: "landing", detail: `${note(s)} There is no turn to stop: it ends when the copy does.` };
  }

  return { sweep, answer };
}
