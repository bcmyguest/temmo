// Home card work totals, cached per checkout on its worktree stamp and its sessions' file-changing activity.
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
const GIT_CONCURRENCY = 2;
const RETRY_MS = 60_000;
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

type Totals = Pick<SessionWork, "files" | "insertions" | "deletions" | "base">;
// retryAt is set when git could not read the checkout; work is then the last totals known, if any.
type Cached = { stamp: string; revision: string; work?: Totals; retryAt?: number };
type Tree = { cwd: string; base?: string; revision: string };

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
  // Session to checkout key, per project: sessions sharing a checkout share one git run.
  const trees = new Map<string, Map<string, string>>();
  const waiting = new Map<string, Tree>();
  const running = new Set<string>();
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
      const cached = cache.get(trees.get(project.cfg.project)?.get(card.id) ?? "")?.work;
      const cost = turnCostFromUsage(records, card.id);
      if (!cached && cost.turns === undefined && cost.lastTurnTokens === undefined) return card;
      return { ...card, work: { ...(cached ?? {}), ...cost } };
    });
  }

  const current = (key: string, stamp: string, revision: string) => {
    const hit = cache.get(key);
    return hit?.stamp === stamp && hit.revision === revision && !(hit.retryAt && hit.retryAt <= Date.now());
  };

  async function refreshTree(key: string, { cwd, base, revision }: Tree): Promise<void> {
    const info = await worktreeStamp(cwd);
    if (!info || current(key, info.stamp, revision)) return;
    const previous = cache.get(key)?.work;
    const gitFile = findExecutable("git", env.PATH);
    const read = gitFile ? await readNumstat(gitFile, env, cwd, base) : null;
    if (!gitFile || !read) {
      cache.set(key, { stamp: info.stamp, revision, work: previous, retryAt: Date.now() + RETRY_MS });
      return;
    }
    const totals = workFromNumstat(read.numstat);
    const extra = await untrackedWork(gitFile, env, cwd);
    const work = {
      ...totals, base: read.base,
      files: (totals.files ?? 0) + (extra.files ?? 0), insertions: (totals.insertions ?? 0) + (extra.insertions ?? 0),
    };
    cache.set(key, { stamp: info.stamp, revision, work });
    if (JSON.stringify(work) !== JSON.stringify(previous)) broadcast();
  }

  function pump(): void {
    for (const [key, tree] of waiting) {
      if (running.size >= GIT_CONCURRENCY) return;
      if (running.has(key)) continue;
      waiting.delete(key);
      running.add(key);
      void refreshTree(key, tree).catch(() => {}).finally(() => {
        running.delete(key);
        pump();
      });
    }
  }

  function schedule(project: Json, rows: Json[]): void {
    const name = project.cfg.project;
    let root = "";
    try { root = projectRoot(name, env); } catch { return; }
    const checkouts = new Map<string, { cwd: string; ids: string[] }>();
    const keys = new Map<string, string>();
    for (const session of listSessions(project.cfg)) {
      const cwd = session.cwd;
      if (typeof cwd !== "string" || !isAbsolute(cwd) || worktreeGone({ cwd, online: Boolean(session.online) }, root)) continue;
      const key = name + "\0" + cwd;
      keys.set(session.id, key);
      const held = checkouts.get(key);
      if (held) held.ids.push(session.id);
      else checkouts.set(key, { cwd, ids: [session.id] });
    }
    // Checkouts no session uses any more leave the cache, so it stays as large as the registry and never thrashes.
    for (const key of new Set(trees.get(name)?.values())) if (!checkouts.has(key)) { cache.delete(key); waiting.delete(key); }
    trees.set(name, keys);
    for (const [key, { cwd, ids }] of checkouts) {
      const revision = diffRevision(rows, ids);
      void worktreeStamp(cwd).then(info => {
        if (!info || current(key, info.stamp, revision)) return;
        waiting.set(key, { cwd, base: threadBase(project, cwd), revision });
        pump();
      }).catch(() => {});
    }
  }

  return { decorate, refresh: schedule };
}
