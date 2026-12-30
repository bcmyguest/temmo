// The operator's writing marks beside the session registry entries: a prompt typed in the session's terminal,
// recorded in the entry itself by recordSession, and a message the operator sent it from the app or phone,
// stamped by sendMessage in a sidecar file beside the entry. The operator's own message counts as "the operator
// wrote first" for a wait-for-reset plan (lib/limit-plan-tick.ts); temmo's own system messages under the
// operator's address do not. The marks live here, apart from the bus client (lib/messaging.ts) and the hook-
// owned registry record (lib/sessions/registry.ts), so neither grows a line for them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// What the marks need: where the project's registry lives, and which session to read or stamp.
type MarkCfg = { stateDir: string; project: string; peer: string; session?: string };
const registryDir = (cfg: Pick<MarkCfg, "stateDir" | "project">): string => join(cfg.stateDir, cfg.project, "registry");

/** When the operator last wrote to this session (ms), or 0: a prompt typed in its terminal or a message it was
 * sent from the app or phone. sendMessage stamps the latter beside the registry entry (noteOperatorMessage). */
export function lastOperatorPromptAt(cfg: MarkCfg): number {
  if (!cfg.session) return 0;
  let typed: unknown;
  try { typed = (JSON.parse(readFileSync(join(registryDir(cfg), `${cfg.peer}#${cfg.session}.json`), "utf8")) || {}).lastOperatorPromptAt; } catch { /* no entry yet */ }
  let sent = 0;
  try {
    const at = Number(readFileSync(join(registryDir(cfg), `${cfg.peer}#${cfg.session}.operator-prompt`), "utf8").trim());
    if (Number.isSafeInteger(at) && at > 0) sent = at;
  } catch { /* no sent-message stamp beside the entry */ }
  return Math.max(Number.isSafeInteger(typed) && (typed as number) > 0 ? (typed as number) : 0, sent);
}

/**
 * Stamps that the operator sent a message to peer#session (ms): the wait-for-reset tick (lib/limit-plan-tick.ts)
 * counts it as "the operator wrote first", next to a prompt typed in the session's terminal. A sidecar file keeps it
 * out of the registry record the hook owns; best effort, like markUrgent: the message arrives either way.
 */
export function noteOperatorMessage(cfg: Pick<MarkCfg, "stateDir" | "project">, peer: string, session: string, now: number): void {
  try {
    const dir = registryDir(cfg);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${peer}#${session}.operator-prompt`), String(now), { mode: 0o600 });
  } catch { /* the message arrives at the next poll either way */ }
}

/** Removes the sent-message stamp beside a session's registry entry, when the entry itself goes (registry.ts). */
export function removeOperatorPrompt(cfg: Pick<MarkCfg, "stateDir" | "project">, address: string): void {
  rmSync(join(registryDir(cfg), `${address}.operator-prompt`), { force: true });
}
