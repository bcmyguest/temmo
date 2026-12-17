# Architecture reviews

The blitz sweeper reads this file to decide whether a review is due: one is due when the newest entry is more than 20 merged `feat` commits old, or when the same area failed review twice. The blitz architect adds an entry here for each review. Put the newest entry first.

## 2026-12-17: the landing and merge path (blitz run mxqwxiuuc7f451)

Baseline: `8e580170`, 35 feat merges since the 2026-12-05 entry (`126ae308`). About a dozen of them changed this area: #244, #245, #246, #248, the mergePr gate, the no-tap merges, #306, #307, #308, #309 and #312.

A review dated 2026-12-14 (blitz run mxmw8kft8a3503) covered the same area, but its entry never reached `main`. The tasks it filed, `one-approval-rule-for-every-merge-path` and `pr-head-push-writes-the-verify-record`, cite an entry this file did not have. Because of that, the sweeper counted from 2026-12-05. This entry replaces it.

**Objective.** Every path that merges a PR into `main` applies the same rules for approval, checks and risk, so a PR cannot merge through one path when another would refuse it.

**Scope.** `lib/land.ts` (`mergePr`), `lib/merge-sweep.ts`, `lib/merge-gate.ts`, `lib/forge.ts`, `lib/pr-flow.ts`, the `land` and `pr-land` actions with `mergeGateAt` in `web/server/ui.ts`, `lib/sandbox-pr.ts`, `lib/verify-record.ts` and `harness-core/`. Out of scope: the phone views, and `pr-ci` CI watching in the runner.

**Findings.**

- Merge method and gate are unified. All three merge calls use `--rebase --match-head-commit` (`test/land-rebase-method.test.mjs`). `harnessGate` in `lib/merge-gate.ts` is the single reader of `harness gate`, and it fails closed. Keep both.
- Approval is still read in three ways:
  - The sweep reads `approved <sha>` progress from the run's reviewers (`approvedTask`, `prTask`).
  - `forgePrOf` reads `task.review.commit` with `decision.action === "accept"`.
  - `mergePr` reads no approval at all (F5 in `docs/code-landing.md`).
  `one-approval-rule-for-every-merge-path` already covers this. It sat blocked on `landing-f1-f6-rebase-in-every-merge-path`, which had already shipped: F1 in #307, and the F6 wiring and `test/forge-land-path.test.mjs` are on `main`. This review closes that blocker.
- The link from a PR to its task is also made three ways: `prTask` in the sweep (approval, run `taskId`, PR link, owner), `linkedTask` in `lib/pr-flow.ts` (`review.branch`), and `taskReviewedAt` in `web/server/ui.ts` (`review.commit === headSha`). Result: a high-risk `team/*` PR merged from the Home Land panel gets no linked task. `mergeGateAt` then passes no `hold` and no `operatorMerge`, so the tap returns 409 "waits for the operator". The Merge answer the sweep recorded on the task is never read on that path.
- The sweep reimplements `gateMerge`. It calls `harnessGate` and does its own wait/operator handling with `heldAnswer` and `mergeHold`. It also runs its own `gh pr merge`, as `mergePr` does. The two paths share their rules only by copy.
- Pushes that write the recorded verify are covered by `pr-head-push-writes-the-verify-record` (PR #337, in review). No new task.

**Constraints.** Existing tests change only through a patch (`existing-test-patch`). `test/land-rebase-method.test.mjs` greps each merge file for `"--rebase"`, so moving the merge call out of `lib/merge-sweep.ts` needs such a patch. The merge policy is still read from `origin/main` (ADR 0004). The forge stays off unless `TEMMO_FORGE_AUTO_MERGE=1` (ADR 0005). The trust bar is the sweep's: approval comes only from the run's reviewer addresses (#206).

**Tradeoffs.** A shared approval and link module replaces three readers with one, but `approvedTask` and `prTask` are the sweep's tested core. Moving them risks the sweep's trust rules, so the sweep's functions move unchanged and the other paths call them. A shared merge helper removes the copy, but the sweep must keep its per-PR refusal handling (block the task once per head, never end the tick), so the helper throws and the sweep catches.

**Risks.** If the unified rule is looser than the sweep's, a phone or forge path could merge a head no trusted reviewer approved. Mitigation: `test/merge-sweep-trust.test.mjs` passes unchanged, and a new test shows `mergePr` refusing a head approved only by a non-reviewer. If it is stricter, solo PRs (whose review packet has no run) stop merging from the phone. Mitigation: the build-review `accept` at the head counts as approval for a PR with no run.

**Decided tasks.**

| Task | Blocked on | Acceptance |
|---|---|---|
| `one-approval-rule-for-every-merge-path` (existing) | none (`landing-f1-f6-rebase-in-every-merge-path` closed as shipped) | As filed: one function answers "approved at this head by a trusted reviewer"; the sweep, `forgePrOf` and `mergePr` call it; `mergePr` refuses an unapproved head; F5 marked done. |
| `one-pr-task-link-for-every-merge-path` | `one-approval-rule-for-every-merge-path` | One function maps a PR (number, branch, head) to its task. The sweep's `prTask`, `linkedTask` in `lib/pr-flow.ts`, and `taskReviewedAt` in `web/server/ui.ts` all use it. A new test: a high-risk `team/*` PR whose task holds the sweep's Merge answer at that head merges through `POST /api/land`; with no answer, the tap blocks that task on the ask. Existing tests pass unchanged. |
| `merge-sweep-calls-gate-merge` | `one-pr-task-link-for-every-merge-path` | The sweep decides through `gateMerge` and merges through the same helper as `mergePr`. One `gh pr merge --rebase` call site remains outside the forge. The `merge-sweep*` tests pass unchanged. A patch under `/tmp/dbg/tmp/` points `test/land-rebase-method.test.mjs` at the new call site and says why. |

## 2026-12-05: pattern runs and the runner (blitz run mxaljq5n9154a4)

Baseline: `63e6124b`, 174 feat merges with no review on record.

**Objective.** Keep pattern runs (factory, feature, blitz, release) easy to change while lanes keep adding role-lifecycle behaviour, and avoid paying for two workflow engines.

**Scope.** `lib/pattern-runs.ts`, `lib/pattern-nudge.ts`, `lib/pattern-checks.ts`, `lib/merge-sweep.ts`, `lib/workflows.ts`, `lib/durable.ts`, and the pattern code inside `runner/runner.ts`. The web graph views and the adapters are out of scope.

**Findings.**

- `runner/runner.ts` is 2481 lines, nearly all inside one `createRunner` closure, and changed in 64 commits since 2026-11-01. Each new role-lifecycle feature (failover #abe52721, wedged-role reaper #185, nudge #188, PR-check wake #199) added a pure planner in `lib/` (good) plus its own stateful glue inside the closure, about 160 `pattern` references in all. Changing role supervision now means reading the whole closure, and many `runner-pattern-*` tests drive a whole runner to cover one decision.
- Two workflow engines ship side by side: `sqlite` (`lib/durable.ts`, the default) and `dbos` (`lib/workflows.ts`, opt-in). `lib/workflows.ts` is full of "mirror the sqlite engine" comments, and the planned DBOS start queue (`concurrency-config-in-the-ui-per-harness`, part c) would be the first feature that exists on only one engine. `DBOS_APP_VERSION` stays `ai-collab-1` on purpose (#176) and must keep that value.
- The DOT trace and the runner share `decide` and `commitDecided`, and `test/factory-trace.test.mjs` covers the graphs without harnesses. Keep both.
- Steer-rule coverage: `temmo-dirs-from-config` still has a stale proof, and `no-service-restart` misses `kill $(pgrep -f temmo-runner)` (task `no-service-restart-does-not-deny-kill-pg`, already filed).

**Constraints.** Runner tests wait on the published event, not on idle. Never restart the live services to prove a change: run a second runner from the worktree (docs/CLAUDE.md). Existing tests change only through a patch. The engine choice is the operator's.

**Tradeoffs.** Extracting role supervision costs one refactor PR that conflicts with any in-flight runner work, so it waits for the concurrency task to land. Dropping an engine removes the mirroring cost but takes away either the zero-dependency default (sqlite) or the Postgres-backed queue and recovery (dbos).

**Risks.** A refactor that changes the order of failover, nudge and the reaper inside `run.wait` breaks replay of in-flight runs. Mitigation: no behaviour change, and the existing `runner-pattern-*`, `pattern-recovery-regressions` and `durable-wake-replay` tests pass unchanged.

**Decided tasks.**

| Task | Blocked on | Acceptance |
|---|---|---|
| `extract-pattern-member-from-runner` | `concurrency-config-in-the-ui-per-harness` | Failover, nudge, check-wake and reaper glue for pattern members moves out of `createRunner` into `lib/pattern-member.ts` behind injected seams (start, save, log, now). No behaviour change. Every existing test passes without edits, and new unit tests cover the module without a runner. |
| `adr-one-workflow-engine` | `concurrency-config-in-the-ui-per-harness` | An ADR in `docs/adr/` that keeps one engine, or that names which features may exist on only one and how a test catches drift. The operator decides through an ask on the task. |
| `reprove-temmo-dirs-from-config` | none | Run `oncebitten replay` on a host that has `oncebitten-checker`, and the rule's `proof.json` is fresh. |
