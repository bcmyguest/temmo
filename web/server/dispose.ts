// Dispose: ends a session the runner owns, as End does, then removes it from the list and keeps it off.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { listAllSandboxes } from "../../lib/sandbox.ts";
import { sessionSandbox } from "../../lib/session-box.ts";
import { disposeSession, downReason, listSessions, readOwned } from "../../lib/sessions/registry.ts";
import { writeState } from "../../lib/state.ts";
import { readJson } from "../../lib/store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- owned records and runner replies are untyped JSON
type Json = any;
type Cfg = Parameters<typeof disposeSession>[0];
type Close = (address: string) => Promise<{ status?: number; body: Json }>;
export type DisposeConfirm = { title: string; text: string; button: string };

const KEPT_MAX = 2_000;

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });
const disposedFile = (cfg: Pick<Cfg, "stateDir" | "project">) => join(cfg.stateDir, cfg.project, "disposed.json");
const ownedOf = (cfg: Cfg, address: unknown): Json => {
  const owned = readOwned(cfg, String(address).split("#")[1]);
  return owned?.address === address ? owned : null;
};

/** When each disposed session left the list (ms). The bus keeps its old messages, which would list it again. */
const disposedAt = (cfg: Pick<Cfg, "stateDir" | "project">): Record<string, number> => readJson<Record<string, number>>(disposedFile(cfg)) ?? {};

function markDisposed(cfg: Cfg, address: string): void {
  const rows = Object.entries({ ...disposedAt(cfg), [address]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, KEPT_MAX);
  writeState(disposedFile(cfg), Object.fromEntries(rows));
}

/** The listed sessions without the disposed ones that said nothing since; one that only the runner still records can be disposed. */
export function withoutDisposed(cfg: Cfg, found: Json[]): Json[] {
  const gone = disposedAt(cfg);
  return found.filter((agent) => agent.registered || !(agent.seenAt <= (gone[agent.id] ?? -1)))
    .map((agent) => (agent.registered || !existsSync(join(cfg.stateDir, cfg.project, "owned", `${agent.session}.json`)) ? agent : { ...agent, onRecord: true }));
}

/** Whether the gateway still has the session's sandbox; an unanswered question counts as yes, so nothing is deleted unasked. */
async function sandboxStays(name: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const { code, records } = await listAllSandboxes({ openshell: env.TEMMO_OPENSHELL_BIN || "openshell", env });
    return code !== 0 || records.some((record) => record.name === name);
  } catch { return true; }
}

const ENDING: DisposeConfirm = {
  title: "End this session and remove it?",
  text: "Temmo first brings the session's saved and uncommitted work back to this PC. Files that git ignores, such as .env and build output, are deleted with the sandbox folder.",
  button: "End and remove",
};
const keptConfirm = (kept: string): DisposeConfirm => ({ title: "Remove this session from the list?", text: `Some of its work is not on this PC. ${kept} Removing the session leaves that work where it is.`, button: "Remove" });

/**
 * Ends and removes a session. Answers `confirm` instead when ending can delete something and the operator has not agreed yet.
 * Throws with an HTTP status when the session runs, the runner does not answer, or work stayed in the sandbox: it is then still listed.
 */
export async function dispose({ cfg, target, confirmed, close, env }: { cfg: Cfg; target: string; confirmed: boolean; close: Close; env: NodeJS.ProcessEnv }): Promise<{ status: string; detail: string } | { confirm: DisposeConfirm }> {
  const owned = ownedOf(cfg, target);
  if (owned) {
    const session = listSessions(cfg).find((item) => item.id === target);
    const ended = owned.status === "ended";
    if (session?.online || session?.runningJobs || (owned.status === "running" && !downReason(owned))) throw refuse(409, "The session is running");
    const sandbox = owned.place === "openshell" && (!ended || owned.kept) ? sessionSandbox(owned) : "";
    const stays = Boolean(sandbox) && await sandboxStays(sandbox, env);
    if (stays && !confirmed) return { confirm: ended ? keptConfirm(owned.kept) : ENDING };
    // An ended session is closed again too: the answer comes after the runner's last write to the registry.
    const reply = await close(target).catch(() => null);
    if (!ended) {
      if (!reply) throw refuse(503, "The session runner is not answering, so the session was not ended and stays listed.");
      if (reply.status !== 200) throw refuse(reply.status ?? 502, reply.body?.error || "The runner refused to end the session");
      if (reply.body?.status !== "ended") throw refuse(409, "The session is still ending and stays listed. Dispose it again in a minute.");
      if (reply.body.kept && stays) throw refuse(409, `Some of its work did not reach this PC, so the session stays listed. ${reply.body.kept}`);
    }
  }
  try { disposeSession(cfg, target); } catch (error) {
    // A session with only an owned record has no registry entry to remove.
    if (!owned || (error as { status?: number }).status !== 404) throw error;
  }
  markDisposed(cfg, target);
  return { status: "Disposed", detail: target };
}
