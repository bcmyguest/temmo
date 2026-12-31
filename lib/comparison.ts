// A comparison: one task given to several agents (docs/threads.md "Compare attempts"). Each is one JSON file named after its
// thread, in the project's state folder. Live facts (what a session does, where it runs) are read from the session
// records and never stored, so a restart of the server loses nothing.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_LABELS } from "../web/lib/new-session.js";
import { MAX_ATTEMPTS, type AttemptPhase, type AttemptRow, type AttemptView, type Comparison } from "../web/lib/compare.ts";
import type { Attempt } from "./attempts.ts";
import { sessionSandbox } from "./session-box.ts";
import { listOwned, type SessionCfg } from "./sessions/registry.ts";
import { readJson, updateJson, writeJson } from "./store.ts";
import { THREAD_ID } from "./threads.ts";

const KEEP_ARCHIVED_MS = 30 * 24 * 60 * 60_000;
// How long a start that left the queue may take to open its session (the runner's own limit is shorter).
const QUEUE_OPEN_MS = 5 * 60_000;
// How long after a turn its work may still be on its way out of the sandbox (runner/turn-end.ts saveTurn).
const SAVE_MS = 60_000;
const FILE = /^(th_[a-f0-9]{16})\.json$/;
const LABELS = new Map<string, string>(Object.entries({ ...HARNESS_LABELS, claude: "Claude" }));

type Owned = ReturnType<typeof listOwned>[number];
type Dir = Pick<SessionCfg, "stateDir" | "project">;

const dirOf = (cfg: Dir) => join(cfg.stateDir, cfg.project, "comparisons");

export function comparisonFile(cfg: Dir, thread: string): string {
  if (!THREAD_ID.test(thread)) throw Object.assign(new Error("Invalid thread"), { status: 400 });
  return join(dirOf(cfg), `${thread}.json`);
}

export function readComparison(cfg: Dir, thread: string): Comparison | null {
  const read = readJson<Comparison>(comparisonFile(cfg, thread));
  return read?.v === 1 && read.thread === thread && Array.isArray(read.attempts) ? read : null;
}

export function writeComparison(cfg: Dir, comparison: Comparison): void {
  writeJson(comparisonFile(cfg, comparison.thread), comparison, { indent: 2 });
}

/** Changes a stored comparison under its lock; throws when it is gone. */
export function changeComparison(cfg: Dir, thread: string, change: (comparison: Comparison) => void): Comparison {
  return updateJson<Comparison>(comparisonFile(cfg, thread), (current) => {
    if (!current) throw Object.assign(new Error("This comparison is gone"), { status: 404 });
    change(current);
    return current;
  });
}

/** Removes the records of threads that are gone, or archived for 30 days. Branches and saved work are not touched. */
export function sweepComparisons(cfg: Dir, threads: { id: string; status?: string; updatedAt?: number }[], now: number): void {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  let files: string[];
  try { files = readdirSync(dirOf(cfg)); } catch { return; }
  for (const file of files) {
    const id = FILE.exec(file)?.[1];
    const thread = id ? byId.get(id) : undefined;
    if (!id || (thread && !(thread.status === "archived" && now - (thread.updatedAt ?? now) > KEEP_ARCHIVED_MS))) continue;
    rmSync(join(dirOf(cfg), file), { force: true });
  }
}

/** The names the operator tells attempts apart by: "Claude" and "Codex", or "Claude 1" and "Claude 2" for the same agent. */
export function attemptNames(harnesses: string[], labelOf: (harness: string) => string | undefined = () => undefined): string[] {
  const names = harnesses.map((harness) => LABELS.get(harness) ?? labelOf(harness) ?? harness);
  const seen = new Map<string, number>();
  return names.map((name) => {
    if (names.filter((other) => other === name).length === 1) return name;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return `${name} ${count}`;
  });
}

export const attemptBranch = (thread: string, n: number): string => `compare/${thread.slice(3, 11)}-${n}`;

/** The attempt's session as the records have it now; a session moved to another model is followed to its successor. */
export function attemptRecord(owned: Owned[], attempt: Attempt): Owned | undefined {
  let record = owned.find((item) => (item.attempt as Attempt | undefined)?.of === attempt.of && (item.attempt as Attempt).n === attempt.n);
  for (let hops = 0; record?.replacedBy && hops < 10; hops++) {
    const next = owned.find((item) => item.address === record?.replacedBy);
    if (!next) break;
    record = next;
  }
  return record;
}

function phaseOf(row: AttemptRow, record: Owned | undefined, cut: boolean, now: number): Pick<AttemptView, "phase" | "reason"> {
  if (!record) {
    if (row.state === "refused") return { phase: "refused", reason: row.reason };
    if (cut && row.state === "waiting") return { phase: "refused", reason: "Temmo restarted before this agent started" };
    if (cut && row.state === "starting") return { phase: "refused", reason: "Temmo restarted while this agent was starting" };
    if (row.leftQueueAt) return now - row.leftQueueAt > QUEUE_OPEN_MS ? { phase: "refused", reason: "It left the queue without starting" } : { phase: "starting" };
    return { phase: row.state === "started" ? "failed" : row.state, ...(row.state === "started" ? { reason: "Its session is no longer on record" } : {}) };
  }
  const report = record.lastReport as { outcome: string; text: string } | undefined;
  if (record.status === "starting") return { phase: "starting" };
  if (record.status === "running") return { phase: (record.approvals as unknown[] | undefined)?.length ? "needs-you" : "working" };
  if (report) return report.outcome === "success" ? { phase: "finished" } : { phase: "failed", reason: report.outcome === "cancelled" ? "Stopped before it finished" : report.text || "Its last turn failed" };
  // Idle with no report yet: the first turn is about to begin.
  return record.status === "ended" ? { phase: "failed", reason: "Ended before it finished" } : { phase: "working" };
}

const savedAt = (record: Owned): number => Math.max(...[record.saved, record.saveFailed].map((save) => (save as { at?: number } | undefined)?.at ?? 0));

// A sandboxed turn has ended and its work is still being copied to the host: a diff now would show the older one.
const saving = (record: Owned, now: number): boolean => {
  const ended = Number(record.lastTurnAt ?? 0);
  return record.place === "openshell" && record.status === "idle" && savedAt(record) < ended && now - ended < SAVE_MS;
};

/** Each attempt with what its session does now and where that session really runs; starting is true while this server still starts them. */
export function attemptViews(cfg: SessionCfg, comparison: Pick<Comparison, "thread" | "project" | "attempts">, starting: boolean, now: number): AttemptView[] {
  const owned = listOwned(cfg);
  return comparison.attempts.slice(0, MAX_ATTEMPTS).map((row) => {
    const record = attemptRecord(owned, { of: comparison.thread, n: row.n });
    const { reason, ...rest } = row;
    const inSandbox = record?.place === "openshell";
    const phase = phaseOf(row, record, !starting, now);
    if (record && phase.phase === "finished" && saving(record, now)) phase.phase = "saving";
    const unsaved = (record?.saveFailed as { reason?: string } | undefined)?.reason;
    return {
      ...rest, ...phase, ...(unsaved ? { unsaved } : {}), ...(record ? { session: String(record.address), at: record.updatedAt, open: record.status !== "ended" } : {}),
      place: record ? (inSandbox ? "sandbox" : "host") : null,
      ...(record && inSandbox ? { sandbox: sessionSandbox({ harness: String(record.harness), project: comparison.project, cwd: String(record.cwd) }) } : {}),
    };
  });
}

/** The open sessions of a thread's attempts: all a post there may reach, whatever its text tags. Null when the thread holds no comparison. */
export function attemptAddresses(cfg: SessionCfg, thread: unknown): string[] | null {
  const comparison = typeof thread === "string" && THREAD_ID.test(thread) ? readComparison(cfg, thread) : null;
  if (!comparison) return null;
  const owned = listOwned(cfg);
  const open = comparison.attempts.flatMap((row) => {
    const record = attemptRecord(owned, { of: comparison.thread, n: row.n });
    return record && record.status !== "ended" ? [String(record.address)] : [];
  });
  if (!open.length) throw Object.assign(new Error("No agent of this comparison can take a message now"), { status: 409 });
  return open;
}

const STOPPED = new Set<AttemptPhase>(["finished", "failed", "refused"]);

/** True once no attempt can still change its work by itself: Compare may open. */
export const allStopped = (attempts: { phase: AttemptPhase }[]): boolean => attempts.every((attempt) => STOPPED.has(attempt.phase));
