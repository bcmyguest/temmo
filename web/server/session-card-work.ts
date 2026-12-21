// Home card work totals, cached on the worktree stamp and the session's file-changing activity.
// Snapshots read the cache. A refresh outside the snapshot runs git after that stamp or revision changes.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { changeSummary } from "../../lib/build-review.ts";
import { readTurnUsage, type TurnUsage } from "../../lib/turn-usage.ts";
import { gitRunner, refInputError } from "../../lib/sessions/git-refs.ts";
import { projectRoot } from "../../lib/sessions/launch.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { listSessions, worktreeGone } from "../../lib/sessions/registry.ts";
import { diffRevision } from "../lib/diff-revision.js";
import { worktreeStamp } from "./thread-diff.ts";

const runFile = promisify(execFile);
const CACHE_MAX = 128;
const BASES = ["origin/HEAD", "main"];
const NUMSTAT_MAX = 512 * 1024;
const UNTRACKED_MAX = 200;
const UNTRACKED_FILE_BYTES = 512 * 1024;

export type SessionWork = {
  files?: number;
  insertions?: number;
  deletions?: number;
  base?: string;
  turns?: number;
  lastTurnTokens?: number;
};

type Cached = { stamp: string; revision: string; work: Pick<SessionWork, "files" | "insertions" | "deletions" | "base"> };

/** Totals from `git diff --numstat`. An empty diff is zero files, not an unknown. */
export function workFromNumstat(numstat: string): Pick<SessionWork, "files" | "insertions" | "deletions"> {
  const summary = changeSummary(numstat);
  return { files: summary.files.length + summary.more, insertions: summary.insertions, deletions: summary.deletions };
}

function turnTokens(usage: NonNullable<TurnUsage["usage"]>): number {
  return usage.prefix + usage.accumulated + usage.output;
}

/** Turn count and last-turn tokens for one address. Records without an address stay out. */
export function turnCostFromUsage(records: TurnUsage[], address: string): Pick<SessionWork, "turns" | "lastTurnTokens"> {
  const mine = records.filter(row => row.address === address);
  if (!mine.length) return {};
  const byTs = new Map<number, TurnUsage[]>();
  for (const row of mine) {
    const group = byTs.get(row.ts) ?? [];
    group.push(row);
    byTs.set(row.ts, group);
  }
  const turns = byTs.size;
  const last = byTs.get(Math.max(...byTs.keys())) ?? [];
  let sum = 0;
  let counted = false;
  for (const row of last) {
    if (!row.usage) continue;
    counted = true;
    sum += turnTokens(row.usage);
  }
  return { ...(turns > 0 ? { turns } : {}), ...(counted ? { lastTurnTokens: sum } : {}) };
}

// oxlint-disable-next-line typescript/no-explicit-any -- thread and project rows are UI JSON
type Json = any;

function threadBase(project: Json, cwd: string): string | undefined {
  for (const thread of project.threads?.list?.() ?? []) {
    const tree = thread.worktree;
    if (typeof tree === "string" && (cwd === tree || cwd.startsWith(tree + "/"))) {
      return typeof thread.baseRef === "string" && thread.baseRef ? thread.baseRef : undefined;
    }
  }
  return undefined;
}

async function readNumstat(gitFile: string, env: NodeJS.ProcessEnv, tree: string, baseRef?: string): Promise<{ numstat: string; base: string } | null> {
  const run = gitRunner(gitFile, env);
  let base = "";
  let resolved = "";
  for (const ref of [baseRef, ...BASES]) {
    if (!ref || refInputError(ref, "base")) continue;
    const merged = await run(["merge-base", "--end-of-options", ref, "HEAD"], tree);
    if (merged.code === 0 && merged.stdout.trim()) {
      base = merged.stdout.trim();
      resolved = ref;
      break;
    }
  }
  if (!base) return null;
  try {
    const { stdout } = await runFile(gitFile, ["diff", "--numstat", "--no-ext-diff", base, "--"], {
      cwd: tree, env, timeout: 10_000, maxBuffer: NUMSTAT_MAX,
    });
    return { numstat: stdout, base: resolved };
  } catch {
    return null;
  }
}

/** Untracked files are part of the checkout's change and never appear in `git diff`. */
async function untrackedWork(gitFile: string, env: NodeJS.ProcessEnv, tree: string): Promise<Pick<SessionWork, "files" | "insertions">> {
  let listed = "";
  try {
    const { stdout } = await runFile(gitFile, ["ls-files", "-z", "--others", "--exclude-standard"], {
      cwd: tree, env, timeout: 10_000, maxBuffer: 4 * 1024 * 1024,
    });
    listed = stdout;
  } catch {
    return { files: 0, insertions: 0 };
  }
  const names = listed.split("\0").filter(name => name && !name.endsWith("/"));
  let insertions = 0;
  for (const name of names.slice(0, UNTRACKED_MAX)) {
    const path = join(tree, name);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile() || info.size > UNTRACKED_FILE_BYTES) continue;
    const body = await readFile(path).catch(() => null);
    if (!body || body.includes(0)) continue;
    const text = body.toString("utf8");
    if (!text) continue;
    insertions += text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
  }
  return { files: names.length, insertions };
}

export function createSessionCardWork({ env, broadcast }: { env: NodeJS.ProcessEnv; broadcast: () => void }) {
  const cache = new Map<string, Cached>();
  const pending = new Set<string>();
  const keyOf = (project: Json, address: string) => project.cfg.project + "\0" + address;
  const usageCache = new Map<string, { mtime: number; rows: TurnUsage[] }>();

  function usageFile(project: Json): string {
    return join(project.cfg.stateDir, project.cfg.project, "turn-usage.jsonl");
  }

  function loadUsage(project: Json): TurnUsage[] {
    const file = usageFile(project);
    let mtime = 0;
    try { mtime = statSync(file).mtimeMs; } catch { mtime = 0; }
    const hit = usageCache.get(file);
    if (hit && hit.mtime === mtime) return hit.rows;
    const rows = mtime ? readTurnUsage(file) : [];
    usageCache.set(file, { mtime, rows });
    return rows;
  }

  function decorate(project: Json, cards: Json[]): Json[] {
    const records = loadUsage(project);
    return cards.map(card => {
      const cached = cache.get(keyOf(project, card.id))?.work;
      const cost = turnCostFromUsage(records, card.id);
      if (!cached && cost.turns === undefined && cost.lastTurnTokens === undefined) return card;
      return { ...card, work: { ...(cached ?? {}), ...cost } };
    });
  }

  async function refreshSession(project: Json, address: string, cwd: string, revision: string): Promise<void> {
    const key = keyOf(project, address);
    if (pending.has(key)) return;
    pending.add(key);
    try {
      let root = "";
      try { root = projectRoot(project.cfg.project, env); } catch { return; }
      if (worktreeGone({ cwd, online: false }, root)) return;
      const stampInfo = await worktreeStamp(cwd);
      if (!stampInfo) return;
      const hit = cache.get(key);
      if (hit?.stamp === stampInfo.stamp && hit.revision === revision) return;
      const gitFile = findExecutable("git", env.PATH);
      if (!gitFile) return;
      const read = await readNumstat(gitFile, env, cwd, threadBase(project, cwd));
      if (!read) return;
      const totals = workFromNumstat(read.numstat);
      const extra = await untrackedWork(gitFile, env, cwd);
      totals.files = (totals.files ?? 0) + (extra.files ?? 0);
      totals.insertions = (totals.insertions ?? 0) + (extra.insertions ?? 0);
      if (cache.size >= CACHE_MAX && !cache.has(key)) cache.delete(cache.keys().next().value as string);
      cache.set(key, { stamp: stampInfo.stamp, revision, work: { ...totals, base: read.base } });
      broadcast();
    } finally {
      pending.delete(key);
    }
  }

  function schedule(project: Json, rows: Json[]): void {
    let root = "";
    try { root = projectRoot(project.cfg.project, env); } catch { return; }
    for (const session of listSessions(project.cfg)) {
      const cwd = session.cwd;
      if (typeof cwd !== "string" || !isAbsolute(cwd) || worktreeGone({ cwd, online: Boolean(session.online) }, root)) continue;
      const revision = diffRevision(rows, [session.id]);
      void worktreeStamp(cwd).then(info => {
        if (!info) return;
        const hit = cache.get(keyOf(project, session.id));
        if (hit?.stamp === info.stamp && hit.revision === revision) return;
        void refreshSession(project, session.id, cwd, revision);
      }).catch(() => {});
    }
  }

  return { decorate, refresh: schedule };
}
