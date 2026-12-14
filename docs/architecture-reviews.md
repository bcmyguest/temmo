# Architecture reviews

The blitz sweeper reads this file to decide whether a review is due: one is due when the newest entry is more than 20 merged `feat` commits old, or when the same area failed review twice. The blitz architect adds an entry here for each review. Put the newest entry first.

## 2026-12-14: the landing path, from request_pr to merge (blitz run mxmw8kft8a3503)

Baseline: `13def1aa`. There have been 31 feat merges since the last review (`126ae308`). Most of them touch landing: #306 (rewrite branches), #307 (harness gate in every merge path), #308 (recorded verify), #309 (CI watcher) and #312 (lane PRs).

**Objective.** One rule set decides what may merge, and it holds on every path that pushes or merges a PR. Then a PR that passes review is not bounced by the harness's own bookkeeping.

**Scope.** `lib/sandbox-pr.ts`, `lib/land.ts`, `lib/verify-record.ts`, `lib/merge-gate.ts`, `lib/merge-sweep.ts`, `lib/forge.ts`, `lib/pr-flow.ts`, `harness-core/` and `.github/workflows/recorded-verify.yml`. The phone views, deploy (`deployHost`) and the sandbox copy-back in `lib/sandbox-claims.ts` are out of scope.

**Findings.**

- The recorded verify lives in the PR body. Only two places write it: `requestLand` (`lib/sandbox-pr.ts`) and `finishBranch` (`lib/land.ts`). Another path pushes PR heads too. The merge sweep's `restackDependents` force-pushes a rebased head with `--force-with-lease` (`lib/merge-sweep.ts`) and writes no record. The new head then fails `recorded-verify`, and the next tick bounces the PR as red CI. A PR opened outside temmo (the docs-only #317) has no record at all and fails the same way. #323 (F1+F6) bounced on seven `recorded-verify` failures. The reopened P1, `harness-v2-step-2-request-pr-and-land-wr`, has to cover the restack push as well, not only the variable default.
- Each merge path answers "who approved this head" differently. The merge sweep reads `approved <sha>` progress written by the run's reviewers (`headApproval`, `lib/merge-sweep.ts`). The phone forge path reads `task.review.commit` with `decision.action === "accept"` (`forgePrOf`, `lib/pr-flow.ts`). `mergePr` (`lib/land.ts`) checks no approval (open item F5 in docs/code-landing.md). A head approved on one path is unapproved on another, and the paths can drift further with each feature.
- What already holds and should stay: the harness gate is one helper (`lib/merge-gate.ts`) that fails closed and is pinned to the head. `checkState` is shared. Every path merges with `--rebase --match-head-commit` (F1, `test/land-rebase-method.test.mjs`).
- Each path runs the same steps in sequence: read the PR, check the head, check CI, run the gate, check approval, merge. That sequence is written out separately in `mergePr`, `approveAndLand` and `sweepMerges`. This is the same pattern the 2026-12-05 review found in the runner, before the planners moved to `lib/`.
- Follow-ups from the 2026-12-05 review: `extract-pattern-member-from-runner` landed (`lib/pattern-member.ts`, b58df451). `adr-one-workflow-engine` is marked done, but its part C (DBOS as the default engine) is not on main: `runner/main.mjs` still falls back to `sqlite`, ADR 0006 is still Proposed, and the `Merge #273?` ask stays open on the done task. The `temmo-dirs-from-config` re-proof is untracked. The task id the sweeper cites, `reprove-temmo-dirs-from-config-oncebitte`, was repurposed for #306 and is done.

**Constraints.** The merge policy is read from `origin/main` (ADR 0004), and auto-merge stays behind `TEMMO_FORGE_AUTO_MERGE` (ADR 0005). Tests use a fake `gh` and never reach the network. Existing tests change only through a patch. Sandboxes have no `gh`, so the record is written on the host. `HARNESS_VERIFY_REQUIRED` is a repo variable that a PR cannot set.

**Tradeoffs.** Moving the record from the PR body to a commit status (R3.2 already uses one for `harness/review`) would survive body edits and PRs opened outside temmo. The cost is a host-side `gh api` status write and a workflow change. The repair keeps the body record and makes every head push write it. Switching storage is left to the ADR. One shared approval rule costs one refactor PR across three files that the in-flight F1+F6 work also touches, so it waits for that work to land.

**Risks.** A shared approval rule that is looser than the sweep's reviewer-address check would let any session approve a head, undoing #206. Mitigation: the shared rule is the sweep's rule, and `test/merge-sweep-trust.test.mjs` passes unchanged. Writing the record inside the restack adds a verify run to each tick that restacks. The sweep has to stay non-blocking: a failed record leaves the PR open and tells the author.

**Decided tasks.**

| Task | Blocked on | Acceptance |
|---|---|---|
| `harness-v2-step-2-request-pr-and-land-wr` (reopened P1, scope note added) | none | As in its detail, plus: a head pushed by `restackDependents` gets a recorded verify at the new sha, covered by a fake-`gh` test. |
| `pr-head-push-writes-the-verify-record` | `harness-v2-step-2-request-pr-and-land-wr` | One helper in `lib/` pushes a PR head and writes its record. `requestLand`, `finishBranch` and `restackDependents` call it. A test fails when `lib/` pushes to a PR branch without it. No existing test changes. |
| `one-approval-rule-for-every-merge-path` | `landing-f1-f6-rebase-in-every-merge-path` | One function (`lib/approval.ts`) answers "approved at this head, by a trusted reviewer" from the task store. The sweep, `forgePrOf` and `mergePr` call it, which closes F5. `merge-sweep-trust`, `forge-land-path` and `land-harness-gate` pass unchanged, and new tests cover `mergePr` refusing an unapproved head. |
| `adr-recorded-verify-storage` | `pr-head-push-writes-the-verify-record` | An ADR in `docs/adr/` keeps the PR-body record or moves it to a commit status, and says what happens to a PR opened outside temmo. The operator decides through an ask on the task. |
| `dbos-default-engine` | none | Part C of `adr-one-workflow-engine`, as written in that task's detail. ADR 0006 is updated to Accepted, and the stale `Merge #273?` ask is cleared. |
| `reprove-temmo-dirs-from-config-proof` | none (needs a host with `oncebitten-checker`) | `oncebitten replay` passes and the rule's `proof.json` is fresh. |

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
