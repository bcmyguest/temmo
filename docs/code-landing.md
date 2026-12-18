# Code landing for sessions without a team

- **Status**: Proposed (design only; no code changes)
- **Task**: design-the-code-landing-flow-for-users-w
- **Base**: origin/main 68513978
- **Reviewer**: a model other than the author's approves this doc before the operator merges it

A session outside a team has no defined path for its commits to be reviewed, handed off and landed. The task that asked for this design says six approved PRs were waiting on the operator's hand-run merges when it was written. This page maps the paths that exist today, proposes one flow for a solo session, and lists what to build next. Where a path is not on `main`, the page says so.

## 1. Today's paths

| # | Path | Trigger | Code | What it does | Gap |
|---|---|---|---|---|---|
| 1 | `request_pr` from a runner-owned session | agent tool call | `lib/surfaces/ops.ts:154`, `lib/sandbox-pr.ts` (`requestSessionPr`), runner's `pr-request` handler (`runner/runner.ts:2554`) | runner copies sandbox commits to the host branch, `git push origin`, opens the PR into `main` through `requestLand` (`lib/land.ts:149`); a note becomes the PR body | no review request, no approval record, no reviewer |
| 2 | `request_pr` from a session the runner does not own | agent tool call | `lib/pr-card.ts`, `docs/approvals.md` | posts a **Create PR** card; nothing runs until the operator taps | one operator tap per PR |
| 3 | `temmo land finish <branch>` | operator or agent shell | `lib/land-cli.ts:42`, `finishBranch` (`lib/land.ts:190`) | `landing: pr` pushes and opens a draft PR; `packet` submits a review packet to a task; `branch` only pushes | a draft PR still needs a human to mark ready and merge |
| 4 | `LAND_FINISH` from a pattern member | reply line | `lib/land-member.ts`, `runner/runner.ts:560`, `lib/pattern-runs.ts:210` | finishes the run branch `team/<run>` on the host | only for pattern runs |
| 5 | Merge sweep | host tick | `lib/merge-sweep.ts`, [ADR 0004](adr/0004-factory-merge-policy-from-main.md) | merges a `team/*` PR when a task records `approved <sha>`, no open finding blocks, checks are green and the policy allows | `team/*` only; reads its mode (`disabled`, `shadow` or `live`) from `origin/main`; `live` today (`.temmo/factory/merge-policy.json`) |
| 6 | Operator merge from the Home Land panel | **Merge**, `POST /api/land {number, headSha}` (`docs/phone-ui.md:302-304`) | `hostLand.merge` (`lib/land.ts:350`) → `mergePr` (`lib/land.ts:233`) | `gh pr merge --rebase --match-head-commit` after checks are green; 409 if the head moved | one tap per PR; checks the head and the checks, not the task's `approved <sha>`; see drift below |
| 6b | Land green reviews | `POST /api/land-reviews` (`docs/phone-ui.md:298`) | opens the PR for each review answered merge when green | opens the PR only; never pushes `main`; leaves the task in `review` | nothing merges; path 6 is still needed |
| 7 | `run_in_terminal` | agent asks, operator clicks Run | `lib/run-terminal.ts`, `lib/surfaces/run-terminal-ops.ts`, [Run in terminal](run-in-terminal.md) | runs an operator-read host script; off unless `runInTerminal` is on | a script per landing; error-prone from a phone |
| 8 | Hand-run fast-forward | operator | `CLAUDE.md` (Worktree sessions and landing); `docs/builders.md:105`; `lib/sandbox-claims.ts:86` and `:288` | `git merge --ff-only` into a host worktree or into `main` | pushes `main` by hand; bypasses the PR and its checks |
| 9 | Runner's PR event | runner | `docs/approvals.md:17` | posts `PR opened|updated for <address> from <branch>: <url>` to the channel | notification only |

**Status on `main` at 68513978.** `lib/forge.ts`, `docs/adr/0005-forge-auto-merge.md` and `test/forge.test.mjs` are on `main`, added by #254 (`de5603d9`). The task `landing-via-providers-approved-changes-m` is that work. F6 is done: the phone's approve-and-land (`POST /api/pr-land`, `approveAndLand` in `lib/pr-flow.ts`) calls `landPr`, which enables auto-merge only when `TEMMO_FORGE_AUTO_MERGE` is `1` and the harness gate allows the head (`test/forge-land-path.test.mjs`).

**Merge method (F1, done).** Every path rebases, pinned to the head: the merge sweep and ADR 0004 (`lib/merge-sweep.ts`), the phone's `mergePr` (`lib/land.ts`) with `gh pr merge --rebase --match-head-commit`, and the forge (`lib/forge.ts`) with `gh pr merge --auto --rebase --match-head-commit`. `test/land-rebase-method.test.mjs` asserts the flag in each path.

## 2. Proposed flow for a solo session

1. **Where the changes live.** One branch per thread, never `main`. The session commits in its OpenShell clone. At each turn's end the runner copies the new commits to the host worktree branch (`syncBack` with `commitsOnly`, `lib/sandbox-claims.ts`; [threads](threads.md#one-branch-per-thread)). Uncommitted work stays in the sandbox and is not landed.
2. **Asking for review.** The session calls `request_pr` with its test proof. The runner opens the PR into `main` (path 1). Today nothing records that a review is wanted. Follow-up F2 links the PR to a task in `review` with its head SHA.
3. **Review.** A reviewer on another model reviews the head against the task's acceptance criteria. An approval is recorded as task progress `approved <head sha>`, the same record the merge sweep reads (ADR 0004). Findings are recorded as `finding <severity> <id>`, and only their author resolves them.
4. **Operator merge from the phone.** The operator opens the Home Land panel, which lists the open PRs into `main` with their check state, and taps **Merge** (path 6). The tap sends the head SHA it looked at, so a push since then refuses the merge. The tap does not record approval: the reviewer's `approved <sha>` is what the sweep reads, and path 6 does not check it, so the flow needs F5 to make it. **Land green reviews** (path 6b) only opens the PR and leaves the task in `review`.
5. **Landing.** When every check on the approved head is green and the policy allows it, the PR merges with `--match-head-commit`. Until F6 wires the forge, the merge goes through the merge sweep (for `team/*`) or path 6 (for anything else).
6. **Notification.** The merge posts the same `PR opened|updated` style event, plus the merged SHA, to the session's timeline.

### Failure states

| State | Detected by | Result | What the session does |
|---|---|---|---|
| Red CI | forge or `mergePr` (`checkState`, `lib/land.ts:126`) | merge refused, PR stays open | fix on the same branch; the head changes, so approval must be given again |
| Push rejected | `requestLand` and `finishBranch` (`lib/land.ts`) | throws `git push <branch> failed: <git's reason>`; the runner answers `failed` with `why` | `fetch_origin`, rebase onto `origin/main`, retry `request_pr` |
| Push rejected on `request_pr` (origin's branch has commits the sandbox head lacks) | `requestLand` with `newBranchOnRewrite` (`lib/sandbox-pr.ts`) | pushes the head to `<branch>-r<n>` (first free n from 1 to 9, never forced) and opens its PR; the answer carries `branch`, `previous` and `supersedes` (the old open PR), and the note says the old branch was not force-updated | nothing to do; close the superseded PR once the new one is reviewed |
| Sandbox clone lacks host commits | `landCommits` (`request_pr` and turn ends) and `landClone` (`lib/sandbox-claims.ts`) | the copy-back refuses; the error (the `request_pr` answer's `why`) names each `lacks host commit <sha> <subject>` with the fix | rebase the sandbox onto `origin/main`, or have the operator push the commit |
| Stale base | the PR shows conflicts or is behind `main` | merge refused until rebased | `fetch_origin`, rebase, push; approval on the old head does not carry over |
| Head moved after approval | `mergePr` (`moved after you looked`) and the sweep's `--match-head-commit` | refused | re-review the new head |
| No approval on this head | forge `verdict` (`lib/forge.ts`, once F6 wires it) and the sweep | refused; the forge makes no call | ask the reviewer for an approval on the new head |
| Risk unknown or too high | forge `verdict` (`lib/forge.ts`, once F6 wires it; `AUTO_MERGE_RISK` is `low` and `medium`) | refused | operator merges by hand (path 6) |

## 3. What it reuses

- `request_pr`, `requestLand` and the runner's `pr-request` answer (paths 1 and 9).
- `finishBranch`'s `packet` landing, which already submits a review packet to a task (`lib/land.ts`).
- The merge sweep's policy, read from `origin/main` (ADR 0004).
- `mergePr`'s head pin.
- From `landing-via-providers-approved-changes-m` (on `main`, unwired): the forge provider (`lib/forge.ts`), the `TEMMO_FORGE_AUTO_MERGE` flag and ADR 0005. F6 wires them into the land path.
- From `pr-and-review-flow-from-the-phone-diff-v` (decided, blocked on `landing-via-providers-approved-changes-m`): the diff view and review comments on the phone.

## 4. New pieces, as proposed follow-up tasks

Each follow-up is a separate task. None is created by this PR.

- **F1. One merge method. Done:** rebase in `mergePr`, the sweep and the forge. *Acceptance:* a test asserts the flag in each path; `rg -- "--merge\b"` finds no merge call.
- **F2. Review link.** `request_pr` takes an optional task id and sets it to `review` with the head SHA. *Acceptance:* a fake-runner test shows the task in `review` with that SHA, and a second push updates the SHA.
- **F3. Reviewer routing for solo branches.** A review request on a solo branch starts one reviewer through `spawn_agent` on a different harness or model than the author's. *Acceptance:* a test with a fake spawn shows one reviewer whose model differs from the author's.
- **F4. Failure notices.** A refused merge or push posts the failing check name or git's reason to the author's timeline. *Acceptance:* a test with a red fake check shows the check name in the notice.
- **F5. Approval card and approval check.** The phone card records `approved <sha>` for the head shown on the card and refuses if the head moved. `mergePr` refuses a merge when the task has no `approved <sha>` for that head. *Acceptance:* a test shows the approval on the shown SHA, a refusal after a push, and a refusal of a merge with no approval.
- **F6. Wire the forge into the land path. Done.** `landPr` (`lib/forge.ts`) runs for an approved PR only when `forgeEnabled()` is true (`TEMMO_FORGE_AUTO_MERGE`), which is off by default. *Acceptance:* with the flag off, a fake `gh` records no `pr merge --auto` call; with the flag on and an approved green PR, one `pr merge --auto --rebase --match-head-commit <sha>` call; with the flag on and a red check or no approval, no call. The existing `test/forge.test.mjs` cases stay green.

## 5. Cost and risk per option

More than one option is viable for steps 4 and 5.

- **A. Forge auto-merge behind a flag (depends on F6).** Cost: one `gh` call per approved PR, and GitHub's auto-merge setting must be on. Risk: a merge without a human tap; the head pin, green checks and the risk gate limit it, and the flag is off by default. A red check should never merge; if one does, ADR 0005 is revisited.
- **B. Keep the sweep and the Home Land panel's Merge only (no forge).** Cost: no new code; the operator taps Merge on each solo PR. Risk: solo branches stall, which is what happens today.
- **C. `run_in_terminal` for each landing.** Cost: the operator reads and runs a script each time. Risk: the script runs as the UI service user; the sha256 check and the 15-minute expiry help, but reading scripts on a phone is error-prone. Keep it as a stopgap only.
- **D. Fast-forward `main` by hand (path 8).** Cost: lowest. Risk: it bypasses the PR and its checks, and agents are not allowed to push `main` (`CLAUDE.md`). Do not use it for solo sessions.

Recommendation: A once F6 is merged, with B as the fallback while the flag is off. D is rejected.

## 6. One question for the operator

Answered: rebase. F1 made `mergePr` rebase like the merge sweep and the forge.

## 5. Phone-started OpenShell sessions: how their commits leave the sandbox

A session started from the phone with `place: "openshell"` (the New session card's OpenShell place, or a start call that names it) commits in a clone inside a shared sandbox. Its commits reach the host only through the copy-back below. Traced at this change; the code is on `main`.

1. **Start.** The runner's start path (`runner/runner.ts`, the `place === "openshell"` branches) gives the session a host worktree on its own branch and opens the project sandbox (`ensureSandbox`, `lib/sandbox.ts`). The worktree's files are uploaded into `/sandbox/work/<worktree>` in that sandbox, and the first prompt carries `SANDBOX_GIT_NOTE` (`lib/sandbox-pr.ts`): no remote, commit, then `fetch_origin` and `request_pr`.
2. **Work.** The agent commits in its clone. Uncommitted files stay in the sandbox.
3. **Turn end.** The runner calls `syncBack` with `commitsOnly`, which runs `landCommits` (`lib/sandbox-claims.ts`). The sandbox bundles `<base>..HEAD` into `/sandbox/out/land/<worktree>`, only that bundle comes down, and the host fetches it and fast-forwards the worktree branch. The timeline then says `landed <n> commit(s) from the sandbox on <branch>; open its PR with: temmo land request <branch>`.
4. **request_pr.** The tool publishes a `pr-request` (`requestSessionPr`, `lib/sandbox-pr.ts`). The runner's `pr-request` handler calls `pushSessionPr`: the same `commitsOnly` copy-back, `refuseLanded`, then `requestLand` (`git push origin` and `gh`), and the verify record for the head. The answer is `done` with the PR URL.
5. **Land.** The operator lands the branch by name (path 3 or 6 above), or the PR merges through the review path. Nothing merges from the sandbox.

Failure states a session can reach, and what it sees:

| State | Where it is caught | What the session or operator sees | Tested by |
|---|---|---|---|
| Turn commits nothing | `landCommits` returns 0 before any bundle; no download | no landing note; the host branch does not move. `request_pr` is refused: `its commits are already in origin/main` or `it has no commits ahead of origin/main` | `test/openshell-no-commit-landing.test.mjs` |
| Uncommitted work | the copy-back carries commits only | nothing lands for the loose files; the note is silent. `land finish` and session close refuse with `commit your work in the sandbox first` | `test/openshell-turn-landing.test.mjs` (uncommitted work stays in the sandbox) |
| Sandbox clone lacks host commits | `landCommits` (`rev-list` against the host HEAD fails) | the turn's landing fails; `request_pr` answers `failed` with `lacks host commit <sha> <subject>` for each, and the fix: rebase onto `origin/main` or have the operator push the commit | `test/openshell-turn-landing.test.mjs`, `test/sandbox-host-only.test.mjs` |
| Sandbox commit rewritten (rebase) | the fast-forward fails and `followRewrite` matches the old tip | the timeline says `followed a rewritten branch`; the host branch follows the new head | `test/sandbox-work-cleanup.test.mjs` |
| Push rejected on `request_pr` | `requestLand` with `newBranchOnRewrite` | the head goes to `<branch>-r<n>` and the answer names `previous` and `supersedes` (see the table in section 2) | `test/request-pr-lane-branch.test.mjs` |
| Runner does not own the session | `requestSessionPr` | the operator's Create PR card, or a `failed` answer when a named `branch` needs the runner | `test/sandbox-pr.test.mjs` |
| Two sessions share one sandbox | per-worktree folders (`/sandbox/work/<worktree>`, `/sandbox/out/land/<worktree>`), a landing queue per worktree, and a claim ledger that deletes the sandbox only with its last claim (`releaseClaim`) | each session lands on its own branch; no shared-sandbox test exists yet | none: a follow-up |

Not verified on a real OpenShell sandbox at this change: the tests above run on `test/helpers/fake-openshell.mjs`. The `git` and `LD_LIBRARY_PATH` gap in [OpenShell sandbox testing](development.md#openshell-sandbox-testing) applies to any change that runs the sandbox's own `git`, and the copy-back runs it.
