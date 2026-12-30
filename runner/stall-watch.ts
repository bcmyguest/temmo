import { broadcastTopic } from "../lib/config.ts";
import { publish, sendMessage } from "../lib/messaging.ts";
import { REPORT_PREFIX } from "../lib/spawn.ts";
import { localModel, MODEL_FIRST_PROBE_MS, modelProblem, NO_ANSWER } from "./model-health.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records and runner state are JSON
type Json = any;

export type StallWatchSeams = {
  now: () => number;
  log: (line: string) => void;
  env: Json;
  stallMs: number;
  modelProbeMs: number;
  sessions: () => Iterable<Json>;
  stopped: () => boolean;
  silentFor: (s: Json) => string;
  down: (s: Json, reason: string, gone: boolean) => void;
  modelDown: (s: Json, problem: string) => void;
};

/**
 * Stalled-turn watchdog: a running session silent past stallMs tells its parent once per stall, or the operator's
 * project channel when it has none; a new adapter event re-arms it. A channel post wakes no session unless it @mentions one.
 * A loopback model is probed once from MODEL_FIRST_PROBE_MS on, and only a failed probe is reported that early. One
 * that only ran out of time may be busy with this very turn: it is reported, and stays online until the usual limit.
 */
export function createStallWatch({ now, log, env, stallMs, modelProbeMs, sessions, stopped, silentFor, down, modelDown }: StallWatchSeams) {
  function sweep() {
    for (const s of sessions()) {
      if (s.record.status !== "running" || s.handoff || s.landing || s.stallNotifiedAt === s.lastActivityAt) continue;
      const at = s.lastActivityAt;
      const idle = now() - Math.max(at, s.checkedAt ?? 0);
      const early = idle <= stallMs;
      if (idle <= (early ? MODEL_FIRST_PROBE_MS : stallMs) || (early && s.probedAt === at)) continue;
      s.probedAt = at;
      const local = localModel(env, s.record.harness, s.record.model);
      if (early && !local) continue;
      const notify = (cause = "") => {
        const stalled = `${s.record.address} has had no activity for ${silentFor(s)}; ${cause || "its turn may be stalled."}`;
        const sent = s.record.parent
          ? sendMessage(s.cfg, s.record.parent, `${REPORT_PREFIX} ${stalled}`)
          : publish(s.cfg, broadcastTopic(s.cfg.project), `${stalled} Stop it with: temmo interrupt ${s.record.address}`, { title: "temmo: stalled turn" });
        void sent.catch((error: Json) => log(`stall notice failed: ${error.message}`));
      };
      if (!early) {
        s.stallNotifiedAt = at;
        down(s, `no harness activity for ${silentFor(s)}`, false);
      }
      if (!local) { notify(); continue; }
      void modelProblem(local, modelProbeMs).then(problem => {
        // Activity during the probe means the turn recovered.
        if (stopped() || s.handoff || s.lastActivityAt !== at || s.record.status !== "running" || (early && s.stallNotifiedAt === at)) return;
        if (!problem) return early ? undefined : notify();
        if (early && problem.startsWith(NO_ANSWER)) return notify(`its model ${s.record.model} ${problem} and may be busy with this turn.`);
        s.stallNotifiedAt = at;
        modelDown(s, problem);
        notify(`its model ${s.record.model} ${problem}. Restart that model server or switch the session's model.`);
      });
    }
  }
  return { sweep };
}
