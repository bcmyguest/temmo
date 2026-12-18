# Auto-deploy on a busy runner

Auto-deploy (`temmo deploy --if-moved`, run by the runner's `auto-deploy` schedule every 5 minutes) must restart `temmo-bus` and `temmo-runner` soon after `main` moves. It must also never end a runner turn mid-turn.

## What went wrong

Before this change, every tick that found a runner turn in flight returned `skipped: N runner turn(s) in flight` with exit 0. With many agents some turn is almost always running, so the restart never came. The tick had already pulled, so the host checkout sat at `origin/main` while the processes ran the old code. The schedule logs any exit 0 as `auto-deploy: ok in N ms`, and a repeated skip stays off the operator channel, so nothing showed the deploy was stuck.

## Mechanism: defer, then drain

1. **Defer.** While turns are in flight, a tick prints `deferred: N turn(s) in flight (<sessions>) since <time>` and stops before `npm ci`. `deploy-last.json` keeps `deferredSince`, the start of the wait, across ticks. A tick that finds no turn in flight deploys at once, as before.
2. **Drain.** Once the deferral is `DEFER_MAX_MS` (10 minutes) old, the next tick builds first. It then asks the runner to hold new turns (`POST /v1/turn-hold {ttlMs}` on the control socket) and polls the in-flight list every 5 s.
   - While the hold is on, the runner starts no new turn. An owned session's input waits before `run.send`, and a wake's batch waits unreserved before `wake.reserve`. Both waits sit outside the durable steps, so the recorded step sequences do not change.
   - A turn already running is never interrupted. It ends on its own, at its next turn boundary.
3. **Restart.** When nothing is in flight, the deploy restarts the UI, verifies it, records the result, and restarts the bus and runner in one transient unit. That unit runs `temmo deploy --settle` and checks both come back (see [Rollback](#rollback)). The new runner starts without a hold. Its sessions take the input that waited, and it logs `auto-deploy: restarted at <sha>`.

A drain tick waits up to `DRAIN_WAIT_MS` (8 minutes). If turns are still running after that, it prints `deferred: draining, N turn(s) in flight (...) since <time>` and keeps the hold. The next tick renews the hold before its build and keeps waiting. The hold is a lease (`DRAIN_HOLD_MS`, 15 minutes), renewed on every poll, so a deploy that dies cannot hold turns for longer than that. A deploy that fails or skips for another reason after draining releases the hold at once.

**Bound.** At most 5 minutes until the tick that first sees the move, 10 minutes of deferral, then the drain. The drain lasts as long as the longest turn that was already running when it began, because no new turn starts. A turn idle past the stall limit (`stallLimitMs`) does not count as in flight, so a hung harness cannot block the drain.

**Why not the alternatives.** Restarting at a fixed deadline would kill turns. Waiting for a natural quiet moment never ends on a busy box, which was the bug. Draining as soon as `main` moves would hold agents for every merge, even when a quiet moment comes a minute later. Deferring first gives that quiet moment a chance.

**Cost.** During a drain, a session whose turn ended waits for the restart before its next turn. Its messages are not lost: they wait in the durable workflow or stay unreserved on the bus.

## What the log says

The `auto-deploy` schedule entry reports its outcome (`reportsOutcome`), so the runner logs the deploy's last output line on the `ok` line:

| Tick | Journal line |
|---|---|
| `origin/main` is the shipped commit | `auto-deploy: ok (unchanged: main at <sha>) in N ms` |
| Another tree is deployed (`--from`) | `auto-deploy: ok (no outcome printed) in N ms`; `temmo deploy --main` returns to main |
| Turns in flight, deferral not yet due | `auto-deploy: ok (deferred: N turn(s) in flight (...) since <time>) in N ms` |
| Drain still waiting | `auto-deploy: ok (deferred: draining, N turn(s) in flight (...) since <time>) in N ms` |
| Restarted | `auto-deploy: runner restarted during the run; not re-run`, then from the new runner `auto-deploy: restarted at <sha>` |
| A check failed and the last good main was restored | `auto-deploy: ok (failed: <reason> at <failed sha>; rolled back to <sha>) in N ms`; the same line goes to the operator channel |

The operator channel gets one message when a deploy is first deferred and one when it starts draining. Ticks that only change the turn count stay quiet.

A manual `temmo deploy` still refuses while turns are in flight (`--force` restarts anyway); only `--if-moved` drains.

## Rollback

A deploy checks each service it restarts, and goes back to the last good `main` when a check fails.

- **UI.** After the UI restarts onto the new build, `deploy/verify-ui.mjs` runs. A failed restart or verify rebuilds the last shipped `main` in the worktree `~/.cache/temmo-deploy/main-rollback`, points the deploy link there and restarts the UI once. The bus and runner have not restarted yet, so they stay on the old code.
- **Bus and runner.** They restart in a transient unit that runs `temmo deploy --settle` from the new tree, so the check outlives the runner's restart. It restarts both, then waits up to 2 minutes for each: the bus must answer `GET /health` (unauthenticated, answered before the token check in `lib/bus.ts`), and the runner must answer `GET /v1/health` on its control socket. A failed restart or check rolls back the same way and restarts the UI, bus and runner once.

Each rollback posts one line to the operator channel: `failed: <reason> at <failed sha>; rolled back to <sha>`. The reason names the failing check, for example `temmo-bus answered 503 on /health` or `UI verify exited 1`, and the failed sha is the build that did not pass. When the rollback cannot build the old commit the line reads `...; rollback to <sha> failed: <error>` and the link stays on the new build; with no earlier main on record it reads `...; no earlier main to roll back to`. The record in `deploy-last.json` keeps the failed sha as `rejected` and the rolled-back commit as `sha`.

A rejected sha is not deployed again until `origin/main` moves on: auto-deploy leaves it alone, and a manual `temmo deploy` skips it unless `--force` is given. A link left on the rollback tree is not a hold for auto-deploy, so the next move of main deploys as usual. A rollback costs one `npm ci` and build of the old commit, so it takes minutes. The rollback restarts the runner again, so a turn running on the new runner when it restarts ends with that restart, as on any restart; the hold that a deploy keeps on is lifted by the restart, so the new runner starts without one.

## First rollout

The drain needs the hold route, and a runner from before this change does not have it: `POST /v1/turn-hold` answers 404. Until the runner restarts once onto this code, the drain can only wait for a moment with no turn in flight. Restart it once with `temmo deploy` when the runner is idle.
