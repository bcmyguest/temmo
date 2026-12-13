# Architecture reviews

The blitz sweeper reads this file to decide whether a review is due: one is due when the newest entry is more than 20 merged `feat` commits old, or when the same area failed review twice. The blitz architect adds an entry here for each review. Put the newest entry first.

## 2026-12-13: landing and the merge paths (blitz run mxm15jyp8cda52)

Baseline: `09d55fdc`, 21 feat commits (31 PRs) since the 2026-12-05 review. Both of that review's runner tasks landed: `b58df451` moved the pattern member glue into `lib/pattern-member.ts`, and ADR 0006 keeps one workflow interface.

**Objective.** Make "may this PR merge?" one decision with one answer, whichever path asks it, before F6 turns forge auto-merge on.

**Scope.** `lib/land.ts` (`mergePr`, `harnessGate`, `mergeHold`, `heldAnswer`), `lib/merge-sweep.ts`, `lib/pr-flow.ts` (`approveAndLand`), `lib/forge.ts`, and the `/api/land` handlers in `web/server/ui.ts`. `request_pr` and the sandbox copy are out of scope: `lane/request-pr-rewrite` owns them.

**Findings.**

- Landing is where the fixes pile up. Since 2026-12-05, 7 of the 12 `fix(land)` and `fix(factory)` commits fix landing: all 5 `fix(land)` and 2 merge-sweep fixes. Several fix the same kind of bug, where one path learned a rule that another path already had: `2998734` (read the Merge answer from the task), `32bef07` (block the task on the hold), `7233bed` and `d185512` (one refused PR must not end the tick).
- Three merge paths, each with its own preconditions:

  | Path | Approval of the head | Harness gate | Policy / risk | Operator hold record | Merge flag |
  |---|---|---|---|---|---|
  | merge sweep (`mergeSweep`) | task `approved <sha>` by the run's reviewer, carried across restack | no | `merge-policy.json` path rules, `noTap` | ask `Merge #N (<short sha>)? It touches ...` + `carriedMerge` | `--rebase` |
  | phone Merge (`mergePr`) | none | yes, fails closed | gate exit 10 | progress `merge held #N at <sha>` + ask `Merge #N? risk high` (`heldAnswer`) | `--merge` |
  | phone approve-and-land (`approveAndLand` → `landPr`) | task approval via `forgePrOf` | no | task risk record, `AUTO_MERGE_RISK` | none | `--auto --rebase` |

  So the same PR at the same head can be refused on one path and merged on another. The in-flight tasks `harness-gate-covers-the-merge-sweep-and` and `landing-f1-f6-rebase-in-every-merge-path` fix two columns (gate, flag) by adding the same call to each path. That closes today's gaps, but the next rule will need adding three times again.
- Two formats for the operator's Merge/Hold answer, each with its own parser and its own rule for when an answer still counts (the sweep matches a short sha in the question, land matches the full sha in a progress line). Neither reads the other's, so a high-risk `team/*` PR held by the phone path asks again when the sweep sees it.
- The pure pieces are good and should stay: `checkState`, `needsOperator`, `openFindings`, `headApproval`, `verdict` in `lib/forge.ts`. What is missing is the one function that combines them.
- Oncebitten: `oncebitten check --base 63e6124b` is clean. `corrections --history 63e6124b..HEAD --dry-run` gives only one-commit themes and no recurring class, so no new rule is proposed. `temmo-dirs-from-config` still fails `doctor` with a stale proof. `replay` cannot run in this sandbox (no `oncebitten-checker`, Docker or OpenShell). Its 2026-12-05 task id `reprove-temmo-dirs-from-config-oncebitte` now has the `request_pr` rewrite's title, so no task tracks the reproof any more.
- Pattern roles in a sandbox cannot file tasks: there is no `task_add` MCP tool, and `temmo task add` needs a bus url that the managed sandbox env does not set. The sweeper hit this, and so did this review.

**Constraints.** Rebase is the merge method (F1). Every path pins `--match-head-commit` and fails closed when the gate does not run. The sweep's policy is read from `origin/main` (ADR 0004). Forge auto-merge stays off by default (ADR 0005). Existing tests change only through a patch.

**Tradeoffs.** Extracting one `decideMerge` now would conflict with the two in-flight lanes, so it waits for them. That means accepting one more round of per-path edits. Merging the two hold formats changes what an open ask looks like on the phone. Asks that are open at deploy time must still read correctly, so the new parser accepts both formats for one release.

**Risks.** Requiring approval on the phone Merge (F5) takes away the operator's one-tap merge for PRs that no reviewer approved. That is a scope change, so it goes to the operator as an ask. A shared decision that is wrong in one row now fails on every path. Mitigation: the decision gets a table test, and each path's existing tests pass unchanged.

**Decided tasks.**

| Task | Blocked on | Acceptance |
|---|---|---|
| `one-merge-decision-for-every-path` | `landing-f1-f6-rebase-in-every-merge-path` | A pure `decideMerge(pr, task, policy, gate, answer)` in `lib/merge-decision.ts` returns `merge`, `ask`, `wait` or `refuse` with a reason. `mergeSweep`, `mergePr` and `approveAndLand` call it and keep only their I/O. A table test runs the same inputs through all three entry points and gets the same verdict. Existing landing tests pass without edits. |
| `one-operator-hold-record` | `one-merge-decision-for-every-path` | One ask/answer record for a merge hold, keyed by PR number and full head sha, written and read by every path and carried across a restack. A PR held on the phone path does not ask again in the sweep. The parser also reads the old two formats for one release. |
| `phone-merge-requires-approval` (F5) | `one-merge-decision-for-every-path`; operator ask | `mergePr` refuses a head that has no `approved <sha>`, or the phone card records the approval for the head it shows. Which of the two is the operator's answer to the ask on this task. |
| `reprove-temmo-dirs-from-config` | none (needs a host with `oncebitten-checker`, Docker or OpenShell) | `oncebitten replay temmo-dirs-from-config` passes and the fresh `proof.json` is committed. `oncebitten doctor` shows no failed proof. |
| `task-add-for-pattern-roles` | none | A sandboxed pattern role can add a task, through a `task_add` MCP tool or by having the bus url in its env. A test shows a role with `TEMMO_MANAGED=1` adding a task that `task_list` returns. |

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
