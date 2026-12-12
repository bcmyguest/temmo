/**
 * Replays one manifest entry for one arm and repetition. The harness runs in a detached git worktree at the entry's base
 * SHA, which is removed afterwards. The factory-config commit and the base SHA must both exist in the repo, or the replay
 * is refused. A dry run uses the fake harness when none is passed; a live run needs a harness (the OpenShell one is not
 * wired yet). Each attempt's turn records are stamped with a run id unique to the task, arm and repetition, and with its
 * task as node, so the scorer can tell attempts apart.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendTurnUsage, type TurnUsage } from "../turn-usage.ts";
import type { Attempt } from "./score.ts";
import type { ManifestEntry } from "./manifest.ts";

export interface HarnessContext { workspace: string; entry: ManifestEntry; arm: string; rep: number }
export interface HarnessRun { merged: boolean; reviewRounds: number; escalations: number; records: TurnUsage[] }
export type Harness = (ctx: HarnessContext) => Promise<HarnessRun>;

export interface ReplayOpts {
  dryRun: boolean;
  arm: string;
  rep: number;
  runId: string;
  configCommit: string;
  usageFile: string;
  repo: string;
  harness?: Harness;
}

export type Replayed = Attempt & { base: string; configCommit: string };

const SHA_LIKE = /^[0-9a-f]{7,64}$/i;

/** The full SHA of a commit in the repo, or null when it is not there. */
function resolveCommit(repo: string, sha: string): string | null {
  if (!SHA_LIKE.test(sha)) return null;
  const r = spawnSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `${sha}^{commit}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** Runs fn in a detached worktree at base; the worktree and its directory are removed when fn returns or throws. */
async function inWorkspace<T>(repo: string, base: string, fn: (workspace: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "fbws-"));
  const workspace = join(root, "ws");
  try {
    git(repo, ["worktree", "add", "--detach", workspace, base]);
    if (git(workspace, ["rev-parse", "HEAD"]) !== base) throw new Error(`workspace is not at ${base}`);
    return await fn(workspace);
  } finally {
    spawnSync("git", ["-C", repo, "worktree", "remove", "--force", workspace], { encoding: "utf8" });
    rmSync(root, { recursive: true, force: true });
  }
}

/** FNV-1a over the string: a stable 32-bit hash for the fake harness. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The dry-run harness: outcome and token records derived from the task, arm and repetition. Touches no files. */
export const fakeHarness: Harness = async ({ entry, arm, rep }) => {
  const h = hash(`${entry.task}|${arm}|${rep}`);
  const records: TurnUsage[] = Array.from({ length: 2 }, (_, i) => {
    const output = 100 + ((h >>> (i * 4)) % 50);
    const accumulated = 1000 + ((h >>> (i * 7)) % 500);
    return {
      ts: i + 1,
      harness: "fake",
      model: "fake-model",
      role: "main",
      run: null,
      node: null,
      pr: entry.pr,
      usage: { prefix: 0, accumulated, cacheRead: 0, output },
      usd: (accumulated * 3 + output * 15) / 1e6,
    };
  });
  return { merged: h % 3 !== 0, reviewRounds: 1 + ((h >>> 3) % 3), escalations: (h >>> 5) % 2, records };
};

export async function replayEntry(entry: ManifestEntry, opts: ReplayOpts): Promise<Replayed> {
  if (!opts.configCommit) throw new Error("a replay needs a pinned factory-config commit");
  const configCommit = resolveCommit(opts.repo, opts.configCommit);
  if (!configCommit) throw new Error(`unknown factory-config commit: ${opts.configCommit}`);
  const base = resolveCommit(opts.repo, entry.base);
  if (!base) throw new Error(`unknown base SHA: ${entry.base}`);
  const harness = opts.harness ?? (opts.dryRun ? fakeHarness : null);
  if (!harness) throw new Error("a live replay needs a harness; the OpenShell harness is not wired yet");
  const run = await inWorkspace(opts.repo, base, (workspace) =>
    harness({ workspace, entry, arm: opts.arm, rep: opts.rep }));
  const runId = `${opts.runId}/${entry.task}/${opts.arm}/${opts.rep}`;
  appendTurnUsage(opts.usageFile, run.records.map((r) => ({ ...r, run: runId, node: entry.task })));
  return {
    task: entry.task,
    arm: opts.arm,
    rep: opts.rep,
    run: runId,
    merged: run.merged,
    reviewRounds: run.reviewRounds,
    escalations: run.escalations,
    base,
    configCommit,
  };
}
