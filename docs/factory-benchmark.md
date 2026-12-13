# Factory benchmark

The factory benchmark replays merged tasks to compare factory arms (engineer model, harness, pad restart threshold) on merge-readiness, review rounds, escalations and cost per PR. Statistics follow HarnessTax (arXiv 2612.05657 §3, §9.3).

This page covers the first slice: the manifest, a dry-run replay, the scorer and the stats. A live replay at each base SHA in OpenShell is not wired yet, and the real 20-30 task by 3 run benchmark waits for the operator to approve its cost.

## Build the manifest

```
node tools/factory-bench.mjs manifest <store.json> [--max 30]
```

The store is the project's task store file, `$XDG_DATA_HOME/temmo/tasks/<project>.json` (default `~/.local/share/temmo/tasks/<project>.json`); see `docs/tasks.md`. A task enters the manifest when it is:

- `done`, with its review decision `accept`;
- carrying a base SHA in its review packet (`review.base`, 40 hex characters);
- carrying a PR number, read from the latest progress line that has `(#N)`, as the landing line does.

Output is JSON: `entries` (task, title, pr, base, criteria, sorted by task id, capped at `--max`), `eligible` (all eligible tasks before the cap) and `skipped` (counts per reason). The criteria are the task's detail, else the review packet's criteria, else the first paragraph of its brief.

## Replay one entry

`lib/factory-bench/replay.ts` exports `replayEntry(entry, opts)`. Options: `repo`, `arm`, `rep`, `runId`, `configCommit` (the pinned factory-config commit; required), `usageFile`, `dryRun` and `harness`. Both the config commit and the entry's base SHA must exist in `repo`, or the replay is refused. The harness runs in a detached git worktree at the base SHA, which is removed afterwards. A dry run uses `fakeHarness` when no harness is passed: it derives the outcome and token records from the task, arm and repetition, so the same inputs give the same result. A live run needs a harness passed in; the OpenShell harness is not wired yet. Turn records go to `usageFile` in the `turn-usage.jsonl` format, stamped with the run `<runId>/<task>/<arm>/<rep>` and the task as node, and the scorer reads them back.

## Score and compare

- `scoreAttempt(attempt, records)` sums one attempt's turns from the token records (`lib/turn-usage.ts`), matched on its run and task. A turn without usage is counted as a turn; a turn with usage but no price makes the attempt's cost null, not zero.
- `summarizeArm(attempts)` gives the merge rate, mean review rounds, escalations, total cost and cost per merge (total cost over merged attempts; null when none merged). Either cost is null when any attempt's cost is unknown.
- `pairedGap(diffs)` (`lib/factory-bench/stats.ts`) takes one paired difference per task, in points, and returns the mean gap, a 95% percentile bootstrap interval, a two-sided sign-flip p-value and whether the gap is "similar": its interval sits within ±10 points. `holm(pvalues)` adjusts a family of comparisons.

Up to 20 pairs the sign-flip test enumerates every sign pattern; beyond that it samples with a seeded generator. Bootstrap and sampling use a fixed seed, so a rerun gives the same numbers.

## Tests

```
node --test test/factory-bench-*.test.mjs
```

These run without model calls or a sandbox.
