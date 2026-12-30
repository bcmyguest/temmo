// Urgent-message markers: sendMessage records one beside a target so the recipient's next hook skips its poll
// throttle and reads the bus at once; the claim path reads the marker through urgentSince. Moved out of the bus
// client (lib/messaging.ts) whole: the marker is one self-contained idea, and neither file grows for it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Cfg } from "./messaging.ts";

function urgentFile(cfg: Cfg, target: string): string {
  return join(cfg.stateDir, cfg.project, "urgent", target);
}

/**
 * Records that an urgent message for target (all, peer, or peer#session) was published. Hooks on this machine read
 * the marker before their poll throttle, so the next hook event polls the bus at once. Best effort: errors are ignored.
 */
export function markUrgent(cfg: Cfg, target: string, now = Date.now()): void {
  try {
    const file = urgentFile(cfg, target);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, String(now), { mode: 0o600 });
  } catch { /* the message still arrives at the next unthrottled poll */ }
}

/** True when an urgent message for this peer or session was marked after `at` (ms). Costs up to three small file reads. */
export function urgentSince(cfg: Cfg, at: number): boolean {
  const targets = ["all", cfg.peer, ...(cfg.session ? [`${cfg.peer}#${cfg.session}`] : [])];
  return targets.some((target) => {
    try { return Number(readFileSync(urgentFile(cfg, target), "utf8")) > at; } catch { return false; }
  });
}
