/**
 * Replays one manifest entry for one arm and repetition. Only the dry-run path exists: a fake harness derives the
 * outcome and token records from the task, arm and repetition, so the scorer and stats run without model money. A live
 * replay at the base SHA in OpenShell is not wired yet and refuses to run.
 */
import { appendTurnUsage, type TurnUsage } from "../turn-usage.ts";
import type { Attempt } from "./score.ts";
import type { ManifestEntry } from "./manifest.ts";

export interface ReplayOpts {
  dryRun: boolean;
  arm: string;
  rep: number;
  runId: string;
  configCommit: string;
  usageFile: string;
}

export type Replayed = Attempt & { base: string; configCommit: string };

/** FNV-1a over the string: a stable 32-bit hash for the fake harness. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export async function replayEntry(entry: ManifestEntry, opts: ReplayOpts): Promise<Replayed> {
  if (!opts.configCommit) throw new Error("a replay needs a pinned factory-config commit");
  if (!opts.dryRun) throw new Error("live replay is not wired yet: dry-run only");
  const h = hash(`${entry.task}|${opts.arm}|${opts.rep}`);
  const merged = h % 3 !== 0;
  const reviewRounds = 1 + ((h >>> 3) % 3);
  const escalations = (h >>> 5) % 2;
  const turns = 2;
  const records: TurnUsage[] = Array.from({ length: turns }, (_, i) => {
    const output = 100 + ((h >>> (i * 4)) % 50);
    const accumulated = 1000 + ((h >>> (i * 7)) % 500);
    return {
      ts: i + 1,
      harness: "fake",
      model: "fake-model",
      role: "main",
      run: opts.runId,
      node: entry.task,
      pr: entry.pr,
      usage: { prefix: 0, accumulated, cacheRead: 0, output },
      usd: (accumulated * 3 + output * 15) / 1e6,
    };
  });
  appendTurnUsage(opts.usageFile, records);
  return {
    task: entry.task,
    arm: opts.arm,
    rep: opts.rep,
    run: opts.runId,
    merged,
    reviewRounds,
    escalations,
    base: entry.base,
    configCommit: opts.configCommit,
  };
}
