# Teams and patterns

A pattern is a graph of roles and handoffs in DOT, stored as `team.dot`. A team is a legacy pattern: one role per member, no handoffs, no runs.

## Model

The shipped template is `lib/team-templates/fix-and-review/team.dot`:

```dot
digraph "fix-and-review" {
  graph [description="Scope, implement, and review one change; the reviewer sends it back up to three times."];
  lead        [agent="cursor:deepseek-v41-flash-1017-high", prompt="Scope the task into one change with acceptance criteria. Hand off to the implementer."];
  implementer [agent="claude:claude-haiku-5-5", prompt="Edit the code and add or run tests. Hand off the diff and test results to the reviewer."];
  reviewer    [agent="cursor:deepseek-v41-flash-1017-high", prompt="Review the diff against the scope. Run node tools/screen-state.mjs --write /tmp/screen-base.json in the base checkout and node tools/screen-state.mjs --against /tmp/screen-base.json in the change. Include which screens changed, and judge whether those screens are the ones the task named. A review without that result is not done. Approve, or request changes with specific points."];
  lead        -> implementer [on="scope", kind="pair", required=false];
  implementer -> reviewer    [on="diff and test results", kind="pair", required=true];
  reviewer    -> implementer [on="changes requested", kind="pair", required=false, cap=3];
  reviewer    -> lead        [on="approved", kind="pair", required=true];
  lead        -> done        [on="finished", kind="pair", required=false];
}
```

Graph attributes:

| Attribute | Values | Default |
|---|---|---|
| `description` | text | none |
| `max_visits` | 1-50 | unlimited |
| `permission` | `auto-afk`, `inherit`, or a Claude permission mode (`default`, `acceptEdits`, `auto`, `bypassPermissions`, `dontAsk`, `plan`) | `auto` for runs |
| `landing` | `pr`, `packet` or `branch`: how a member finishes branch work ([Landing policy](#landing-policy)) | a draft PR when GitHub is reachable, else a review packet |
| `fallbacks` | comma-separated `harness` or `harness:model` list: the chain this team's roles continue on after their own `fallback`, in place of `defaults.json` `fallbacks` ([Enforcement](#enforcement)) | `defaults.json` `fallbacks` |

Node attributes (a node is a role; its name is `[a-z][a-z0-9-]{0,23}`):

| Attribute | Values | Default |
|---|---|---|
| `agent` | `claude`, `codex`, `cursor` or `opencode`, optionally `:model` checked against the model lists | required |
| `count` | whole number 1-8: N instances of the role | 1 |
| `skill` | a skill name, `[a-z0-9][a-z0-9-]{0,63}` | none |
| `prompt` | the role's responsibility, 1-1000 characters | required for a role in a run |
| `fallback` | comma-separated `harness` or `harness:model` list, tried in order when the role's session fails, before the graph's `fallbacks` or else `defaults.json` `fallbacks` ([Enforcement](#enforcement)) | none |
| `code_mode` | `on` or `off`: native code mode for this role's session ([Code mode](code-mode.md)) | `defaults.json` `codeMode`, else on |
| `pattern` | a pattern name: makes the node a call node ([Call nodes](#call-nodes)); it then takes no `agent`, `skill`, `fallback` or `code_mode` | none |

Edge attributes (a handoff; `done` is the only node that is not declared):

| Attribute | Values | Default |
|---|---|---|
| `on` | the event name, 1-60 characters | required |
| `kind` | `pair`, `broadcast` or `fan-in` | `pair` |
| `required` | `true` or `false` | `false` |
| `cap` | whole number 1-10, role-to-role handoffs only | none |
| `overflow` | another event from the same role, on an edge with `cap` | none |

Checks: unknown attributes, kinds, harnesses and models, and edges to undeclared nodes fail with the line number. A node with no `prompt` fails with the node's line ("role `<id>` needs a prompt"). A pair edge needs both roles to have the same `count`. The digraph name is the team name and must match its folder. The first node is the entry role; every role must be reachable from it, and at least one edge must reach `done`.

### What loads from wteam files

Loads: `digraph` with `graph [...]`, node and edge statements, `//` and `/* */` comments, node ids of letters, digits, `_` and `-` (quoted when they contain `-`). Attributes as in the tables above.

Warnings, not errors (the parser reports each with its line; the editor lists them above the text, and the file keeps them as written): `shape`, `label`, `handoff_tokens`, `continue`.

Does not load (the file shows `invalid` with the line):
- `count="$pairs"` or any `$variable`; `count` takes a whole number 1-8.
- `node`, `edge` and `subgraph` defaults.
- Gate nodes: a node with no `agent`.
- An unquoted id containing `-` (`quote ids containing -`).
- Role-to-agent mapping. A role's `agent` is written in the file.

## Enforcement

- Team and pattern members start managed: native subagents are off and shell harness starts are refused. This is cooperative, not a security boundary: it keeps agents on `spawn_agent`, but an agent with a shell can still find a way around it. A member hands work on with `spawn_agent` (see [Agents starting agents](messaging.md#agents-starting-agents)).
- `required: true`: the run finishes only after this handoff has fired. `finished` before that is refused and names the missing handoff.
- `required: false` (guidance): the active role may skip it.
- `cap`: a handoff that would exceed `cap` suspends the run and notifies the operator. Each advance that fires the handoff counts once.
- `overflow`: past the cap, the run fires the named event instead of suspending, as if the role had sent it. The target event cannot overflow again.
- `max_visits`: a handoff that would exceed `max_visits` for a role instance suspends the run and notifies the operator. The entry role counts as its first visit.
- `permission`: the permission mode for this team's roles. A run's Claude start takes the value, else `auto`. A runner-owned Codex, OpenCode or Cursor role takes the runner mode the value names (`default` is `supervised`, `acceptEdits` is `accept-edits`, `auto`, `bypassPermissions` is `full-access`) when the harness has it, else `auto` where offered, else `supervised`. A run in OpenShell always runs `full-access`. `bypassPermissions` starts only in OpenShell or with `TEMMO_ALLOW_HOST_AGENT=1`. `/team-permission <team> <mode>` in a session chat asks the operator to Apply or Cancel on a phone card, and rewrites this attribute only on Apply. `temmo team start <team> <member> --permission <mode> "<task>"` sets one launch of a plain (non-`team.dot`) team's member; a `team.dot` team refuses it.
- In a suspended run, the operator can confirm the pending handoff in the run view. The confirmation applies to that handoff only and is recorded with the operator’s login.
- `fallback`: the `harness:model` list the role continues on, in order, when its session fails, ahead of the graph's `fallbacks`, else `defaults.json` `fallbacks`. The role does not ask the operator to switch. The runner (`failoverRole` in `lib/pattern-runs.ts`) starts the next model of that chain for the same role instance, with the role's brief, its last handoff note and a takeover line, when the session cannot start, its turn ends in an error or a usage limit, or its session is gone (ended or missing) for `patternOfflineMinutes` (default 10). The run records each move in `failovers` (role, instance, from, to, reason) and closes the replaced session. A model already tried for the instance is skipped.
- Switch model (the run view, phone or desktop): each live role instance of a running team run has a control that lists the `harness:model` choices the model lists offer, without the one it runs on. Confirming it is an operator failover through `switchRole` (`lib/pattern-runs.ts`), recorded with reason `operator`: the role's brief, its last handoff note and a takeover line carry over, and the old session closes once any turn it is still in has ended. A switch never cuts a turn: while the instance's session is in a turn the switch is refused ("is in a turn; switch it once the turn ends"), and a target that does not start leaves the role on its session. The target is checked like a DOT member, so an unknown harness or model is refused. It switches one role instance and leaves the team's graph and snapshot as they are; switching a whole running team is a later slice. Code: `switchMember` in `lib/pattern-member.ts`, `POST /v1/pattern-runs/switch` on the runner control socket, and the run view's `SwitchModel` in `web/app/patterns-page.jsx`.
- `fallbacks` (graph): replaces `defaults.json` `fallbacks` for every role of this team; a role's own model is skipped, so `fallbacks="claude:claude-opus-5-5,claude:claude-haiku-5-5"` moves an Opus role to Haiku and a Haiku role to Opus and never leaves Claude. The factory, feature, blitz, release, docs, ux and scout templates set it. Other teams keep `defaults.json` `fallbacks`.
- A start that fails with `sandbox is not ready` (OpenShell still bringing a sandbox up after a restart) is tried once more on the same model before the chain. The upload itself retries that error for up to 3 minutes first.
- A role whose chain is spent fails the run with every reason and notifies the operator.
- A live role idle with no handoff or turn for `patternIdleHours` (default 6), or gone that long, fails the run ("role pm idle since <date>"). The clock reads the turn the owned record last started or ended (`lastTurnAt`), not `updatedAt`: a runner restart or resume rewrites the record without moving the run. A role in a turn with no harness event for that long fails the run too ("role pm stuck in a turn since <date>"): a hung harness, or a turn whose run events never reached the runner. A child run whose parent run is no longer running fails ("parent run <id> is failed"). The runner checks once a minute (`reapPatternRuns`), cancels the run's workflow and closes its sessions, so an old run never launches fresh agents.
- A role turn that ends successfully with no `PATTERN_ADVANCE`, while the run is running and the session holds a live role, gets a nudge turn: the run, the role, its allowed events (the graph's outgoing edges) and the handoff line. It gets at most `patternNudges` (defaults.json, default 2; 0 turns nudging off) per entry into the role; a handoff into the role starts the count over. A turn that answered a peer or operator message is neither nudged nor counted, so a role can answer questions without being pushed to guess an event. Neither is a turn that ends while the role waits on the operator: an unanswered `ask_question`, an open approval card, or a task question it asked (`task_update` ask) with no answer yet; the turn after the answer counts as usual. Nor is a factory PM or lane with nothing to build while the open PR cap holds (`maxOpenPrs` below). After the last nudge with no handoff the role fails over to its next fallback model ("ended 3 turns without a handoff"); with the chain spent the run fails. The idle reaper below stays the backstop. Code: `lib/pattern-nudge.ts`, `nudgeMember` in `runner/runner.ts`.
- A running run whose PR (branch `team/<run id>`) has a failing check wakes the run's live role with the failure, so no one has to poll PRs. The role gets the PR and head SHA, each failing check with its job, failing step, the last 30 lines of its failed log (`gh run view --job <id> --log-failed`) and its link, plus the events it can send. Failing means what the merge sweep reads from the same `gh pr list` rollup (`teamPrs` in `lib/merge-sweep.ts`), so a failed trace or TLC job wakes it like any other check. A role that holds a call node is skipped; with several live roles the first is woken. It is a runner default, not a DOT attribute, since every run with `landing="pr"` has one PR on a known branch. One set of failing jobs wakes once; a rerun that fails again wakes again, at most `patternCheckWakes` times per head SHA (defaults.json, default 2; 0 turns it off). A push starts the count over. The runner checks with the reaper, once a minute. Code: `lib/pattern-checks.ts`, `wakeOnFailedChecks` in `runner/runner.ts`.
- A turn that ends with `PATTERN_ADVANCE` does not take the pad threshold restart (`TEMMO_PAD_RESTART_TOKENS`): the restart opens a fresh conversation, and before this change the handoff in the old one was dropped (factory run mx9hytstf762a2, 2026-12-04).
- A scheduled pattern tick (`runner/pattern-tick.mjs <pattern> "<task>"`) starts a run unless an earlier run of the same pattern and task is unsettled, and then logs which: `skipped: run <id> stuck since <date> (role <role> idle: <session>)` or `skipped: run <id> running since <date>`.
- Only a live instance's session can advance a run. The operator's UI can override and records the operator's login on the handoff.
- A run uses the pattern snapshot taken at start; later edits to the file do not change it.
- Handoff notes reach the next role labeled as untrusted data.
- A finished or failed run sends each role's session a closing message ("Stop work on this run"). The operator gets a project broadcast on failure.
- New DOT runs share the runner’s start rate limit. Roles within a run can start as soon as their handoff is ready. Legacy JSON patterns use the project’s 10-second start gate.

## Landing policy

A member never pushes `main`. When its work is on a branch, it finishes with:

```sh
temmo land finish <branch> --proof <file> [--landing pr|packet|branch] [--task <id>]
```

`--proof` names a file with the commands the member ran and their output. The graph attribute `landing` picks the policy, and a local run's role brief names the matching command (`--landing <policy>` only when the team sets one):

| `landing` | Result |
|---|---|
| unset (also a session without a team) | `pr` when `origin` is a GitHub URL and `gh auth status` passes, else `packet` |
| `pr` | Pushes the branch and opens a draft PR into `main` (or reuses the open one). The body lists the commits and the proof. Refused without GitHub; no fallback. |
| `packet` | Pushes nothing. Puts a review packet ([builder review packet](builders.md#review)) for the branch on the project's task board: on `--task <id>`, else on a new task `Review <branch>: <subject>`. Its check reads `not run by the host` with the start of the proof, so it never counts as green. |
| `branch` | Pushes the branch only. |

```dot
digraph "ship" {
  graph [landing="pr"];
  ...
}
```

The attribute is parsed by `lib/catalog/dot.ts`, carried on the pattern by `withExtras` (`lib/catalog/pattern-model.ts`), and kept in the run snapshot, so a later edit does not change a running team. An unknown value fails with its line.

### Finishing from an OpenShell sandbox

A member in an OpenShell sandbox has no `temmo` CLI, no host git and no network beyond its harness API and the host's bus, so it cannot run `land finish`. Its brief tells it to put this line last in its reply, or just before the `PATTERN_ADVANCE` line:

```text
LAND_FINISH {"proof":"<commands you ran and their output>"}
```

After the turn, inside the session's `run.wait` step so the recorded DBOS op sequence is unchanged, the runner on the host (`lib/land-member.ts`) refuses the request unless:

- the session runs in OpenShell, is a member of a running pattern run, and its owned record's folder is that run's worktree (`.claude/worktrees/team-<run>`);
- the host worktree is on `team/<run>`; `main` and `master` are always refused;
- a proof is given, unless the team's `landing` is `branch`.

The member supplies only the proof. The branch, the worktree and the landing policy come from the runner's records and the run snapshot. The runner then copies the sandbox's commits to the worktree (refused while the sandbox has uncommitted changes) and runs `finishBranch` there with the host's git and `gh`. The result, or the reason for a refusal, appears in the session's timeline. It runs before the reply's handoff, so the next role finds the PR or packet. The sandbox gains no command, network access or credential.

## Runs and kinds

A role with `count` N runs N live instances; each has its own session and its brief says "Instance i of N".

- `pair`: instance i of the source hands to instance i of the target. Both roles need the same count.
- `broadcast`: the handoff activates every instance of the target.
- `fan-in`: the handoff waits until every instance of the source role advances on this event, then activates the target.

`pattern start <name> "<task>"` creates a run with the entry role live and starts its sessions with the task and its allowed events. `pattern advance <run> "<event>" ["note"]` takes the handoff named by the event from the calling live instance. The next role receives a temmo message; a role with no session yet starts one.

DOT patterns start through the local runner. It checkpoints the compiled graph and queues advances in its durable log. A run waiting for an event resumes after a restart. If a restart interrupts a handoff, the run fails when repeating it could duplicate an agent launch or a message.

A restart that interrupts the start of a run, before every entry role has its session, starts the run again once under the same id (`lib/pattern-start-cut.ts`). What the cut start left is settled first: a queued start is waited for, an opened session is kept, and one that never opened is cancelled and its record ended. The repeat uses the run's own worktree and sandbox name, so no second session or sandbox results. The run ends instead, with the reason on its page, when the factory is paused, off or outside its hours, when new work is paused for the project, or when a second restart cuts the repeat.

Each new DOT run shares one worktree (`.claude/worktrees/team-<run>`, branch `team/<run>`) across all its roles. Every role needs an OpenShell-capable adapter: Cursor roles share the run's team sandbox; Claude roles run in the project box `aic-cl-<project>` and share the clone `/sandbox/work/team-<run>`. A role requests a handoff by ending its reply with `PATTERN_ADVANCE {"event":"<event>","note":"<optional note>"}`. The runner verifies that the session belongs to a live role. Operators can advance or confirm handoffs from the UI.

`pattern cancel <run> "<reason>"` is operator-only (the CLI refuses an agent session; there is no MCP tool). It goes through the runner's control socket (`POST /v1/pattern-runs/cancel`): the runner fails the run with `operator: <reason>`, cancels its DBOS workflow, closes its role sessions and cancels its running child runs the same way. A run already settled by hand keeps its first error and still loses its workflow and sessions, so cancel is also the cleanup for a run settled outside the runner. It prints one line per run: id, status, workflow status, sessions closed, error.

`pattern rebrief <run> <role> [instance]` re-sends a role's brief to the session(s) the run holds for that role (every instance, or only `instance`, counted from 1). Use it when a role session woke into a fresh conversation without its role, for example after its sandbox was recreated and its transcript lost. The brief is the one a handoff sends (`roleBrief` in `lib/pattern-runs.ts`), with the last handoff into that instance and a line saying the brief is re-sent because the conversation was lost. A runner run's brief goes through the runner's session input (`POST /v1/sessions/<harness>/<label>/send` on the control socket), the path the runner's own handoff briefs take, so it arrives as runner input, never as a peer message; any other run delivers it as its handoffs do. It writes nothing to the run: the active role, the live instances and the handoff log stay as they are. The run must be running or suspended, and a call role has no brief to re-send. It prints one line per session: run, role, instance, address, delivery status, and exits 1 when a delivery failed. Example from the operator's shell: `TEMMO_PROJECT=ai-collab temmo pattern rebrief <run> pm`.

The runner stores run state in `<stateDir>/runner/pattern-runs/<project>/<run>.json` and still reads earlier project run records. `pattern status <run>` lists the role sessions, notes and handoff log.

### Call nodes

A node with `pattern="<name>"` is a call node. When a handoff enters it, the runner starts `<name>` as a child run, records the call role's address as `run:<child id>`, and writes `parent: {run, role, index}` into the child run. The child's task is the call node's prompt, the parent's task and the note that entered it (labeled untrusted). When the child run ends, the runner advances the call role on `done` or `failed`, with the child's last note or error; a call node leaves only on those two events. If the parent has no handoff for the event, the parent fails. A child run skips the operator's 10-second start gap. Each call instance is its own run, so `count=3` gives three children with three worktrees and branches. Call nodes need the runner; a host run without it refuses them. The reaper reports a child's end within a minute if the runner missed it.

## Factory

`lib/team-templates/factory` is the software factory; `feature`, `blitz`, `antimemetics`, `release`, `docs`, `ux` and `scout` are its child patterns. [ADR 0003](adr/0003-factory-calls-child-patterns.md) records why.

```mermaid
flowchart LR
  pm -- "backlog ready (broadcast)" --> lane
  lane -- claimed --> feature[["feature x3 (child run)"]]
  feature -- "done / failed" --> lane
  lane -- "round over (fan-in)" --> pm
  pm -- "blitz due" --> blitz[["blitz (child run)"]] -- "done / failed" --> pm
  pm -- "cleanup due" --> antimemetics[["antimemetics (child run)"]] -- "done / failed" --> pm
  pm -- "release due" --> release[["release (child run)"]] -- "done / failed" --> pm
  pm -- "docs due" --> docs[["docs (child run)"]] -- "done / failed" --> pm
  pm -- "ux due" --> ux[["ux (child run)"]] -- "done / failed" --> pm
  pm -- "scout due" --> scout[["scout (child run)"]] -- "done / failed" --> pm
  pm -- "direction due" --> ceo -- "course set" --> pm
  pm -- stop --> done
```

| Role | Model | Job |
|---|---|---|
| factory `pm` | Opus | Turns the CEO's direction into tasks with blockers in the task store, decides or closes the open tasks docs, ux and scout file; after each round or child run picks the next step ([cadence](#upkeep-docs-ux-and-scout)) |
| factory `lane` x3 | Haiku | Claims one decided task at a time (owner, `building`, and `run` set to the lane's factory run, which replaces any run the task named; the feature child then records its own run id, so `releaseOrphans` follows its `team/<run>` branch), names the base branch when a blocker is unmerged so the feature stacks on it, records the PR on the task |
| factory `ceo` | Opus | Writes the next direction against `MISSION.md`, reading the newest scout note |
| feature `engineer` | Haiku | Builds test first, updates the README, `docs/*.md` and CLI help its change affects in the same PR, lands with LAND_FINISH (`landing="pr"`), sends `built`, or `stuck` after two failed attempts |
| feature `reviewer` | Opus | Approves (task progress `approved <sha>`), sends `changes` once (`cap=1`); a second `changes` overflows to `escalate`. A user-facing change with stale docs is a medium finding, which blocks the merge |
| feature `senior` | Opus | Takes over the branch after `stuck` or `escalate` |
| blitz `sweeper`, `architect` | Opus | `oncebitten suggest`, accept or reject rules, fix violations; an architecture review when due |
| antimemetics `head`, `reviewer` | Opus | Removes code the repo no longer needs, one item per commit with evidence; the reviewer repeats the evidence search ([Anti-Memetics Division](#anti-memetics-division)) |
| release `release` | Haiku | Checks each release CI cut against the merged commits; ends its note `user-facing: yes` or `no` |
| docs `auditor`, `reviewer` | Opus | Audits README, `docs/*.md`, CLI help, MCP tools and config keys against the code; fixes drift in one PR, files larger gaps |
| ux `walker`, `reviewer` | Opus | Walks the web UI in Chromium and the CLI first run; fixes small friction in one PR, files larger friction |
| scout `scout`, `reviewer` | Opus | Compares 4 to 6 comparable tools against temmo in `docs/research/scout-<date>.md`; files at most 5 tasks |

Gating: lanes stop claiming and send `round over` when 5 tasks reached done since the newest done `blitz-*` task, or when no task is ready. `round over` is a fan-in, so the PM wakes only when all three lanes stopped, and no lane is live while the blitz child runs. After a blitz the PM sends `cleanup due` for an antimemetics run. The PM sends `backlog ready` again after the blitz, antimemetics run, release check, docs, ux or scout run, or CEO.

Agents do not wait on a PR: the feature run ends at approval and the lane claims the next task, stacking on the unmerged branch when the next task is blocked by it.

The PM writes acceptance criteria into each task's detail before it moves to `decided`; the engineer builds to them and the reviewer approves against them, not only against the engineer's tests. The criteria are plain text with no spec format of their own: the PM, engineer and reviewer prompts are the only readers, so an adopted spec tool replaces them by changing those three prompts to read its spec instead of the task detail. When a task fails or its PR is held, the PM sends its dependents (tasks it blocks) back to `open` or closes them.

The PM, lanes and reviewers run in OpenShell by default, so their `task_list`, `task_update` and progress posts reach the host task store through the bus; the runner registers each role's session on the host, which the bus checks before it serves the call ([Sandboxed sessions](tasks.md#sandboxed-sessions)).

### Upkeep: docs, ux and scout

On `round over`, and whenever a child run or the CEO returns, the PM sends the first event whose condition holds. It finds the newest run of each kind by task name: every child run adds a `<kind>-<date>` task (`release-<version>` for release checks).

| # | Condition | Event |
|---|---|---|
| 1 | a blitz returned and no `antimemetics-*` task is newer than its `blitz-*` | `cleanup due` |
| 2 | a release check returned `user-facing: yes` and no `docs-*` task is newer than its `release-*` | `docs due` |
| 3 | a release check or docs run returned and 2 or more `release-*` tasks are newer than the newest `ux-*` (or none exists) | `ux due` |
| 4 | round over and 5 or more tasks done since the newest done `blitz-*` | `blitz due` |
| 5 | round over and a merge since the newest `release-*` | `release due` |
| 6 | the newest `scout-*` task is 7 or more days old or missing, or 3 or more rounds passed since the CEO set course and no `scout-*` is newer | `scout due` |
| 7 | 3 or more rounds since the CEO set course | `direction due` |
| 8 | otherwise | `backlog ready` |

Scout precedes each direction, so the CEO reads a fresh note. Releases are cut per merge, so `ux due` fires about once per release check that shipped two or more versions.

Each of the three runs adds its own `<kind>-<date>` task, sets it `building`, and ends in one PR (`landing="pr"`, opened with `request_pr`) whose role named `reviewer` records `approved <head sha>` on that task, so the [merge sweep](#merge-policy) merges it like a feature PR; the merge-policy `never` paths still need a tap. A third round of `changes` overflows to `rejected` and ends the run instead of suspending it. A run with nothing to fix sends `clean` (docs, ux). Gaps too big for the run become `open` tasks titled `docs: …`, `ux: …` or `scout: …`; the PM decides or closes them like any other task. Nothing in these runs waits on the operator.

- **docs** (`auditor`): checks CLI commands and flags (`node scripts/temmo.mjs help`, `lib/cli.ts`), MCP tools (`scripts/temmo-mcp.mjs` against [Approvals](approvals.md) and [Messaging](messaging.md)), config keys (`lib/config.ts` against [Configuration](configuration.md)) and claims in `docs/*.md`, starting with what the release shipped. It fixes docs and help text, never behavior.
- **ux** (`walker`): builds the web UI and captures each `tools/screen-state.mjs` route at 390 and 1280 px with `tools/ui-screens.mjs` into `/tmp/ux-<date>` (the sandbox image's Chromium, `CHROME_PATH`), runs `tools/smoke-ui.mjs`, and walks the CLI first run in a scratch `HOME`. Each friction goes on `ux-<date>` with steps and a screenshot path; fixes come with a test (`TEMMO_BROWSER_TEST=1` for browser tests).
- **scout** (`scout`): reads `MISSION.md`, `README.md` and the previous note, picks 4 to 6 tools (multi-agent coding factories, agent messaging buses, coding-agent harness UIs), and writes `docs/research/scout-<date>.md` with sources and a comparison table; each claim carries a link.

Scout's reach is limited by the OpenShell policy of the project sandbox (`aic-cl-<project>`, `builderPolicy` in `lib/builder/policy.ts`): it allows the model API, the host bus, the package registries in `PACKAGE_HOSTS`, read-only GitHub (`WEB_HOSTS`: `github.com`, `api.github.com`, `raw.githubusercontent.com`, for the `claude` and `node` binaries), plus hosts listed in `~/.config/temmo/sandbox-hosts.json`. Runner sessions keep Claude's `WebSearch` and `WebFetch` (`CLAUDE_SESSION_TOOL_DENY` omits them). `WebSearch` is a server tool the Anthropic API runs, so its traffic is the allowed `api.anthropic.com` call; `WebFetch` fetches from the sandbox, so it reaches only the allowed hosts. Neither was measured inside the sandbox (2026-12-13). The sandbox has no `gh`, so scout reads GitHub over HTTPS: READMEs from `raw.githubusercontent.com/<owner>/<repo>/HEAD/README.md` and repository data from `api.github.com/repos/<owner>/<repo>` (unauthenticated, so GitHub's anonymous rate limit applies). The `read-only` access lets only reads through. The npm registry (`registry.npmjs.org/<name>`) and PyPI (`pypi.org/pypi/<name>/json`) remain reachable.

### Factory states

Each project's factory is in one of four states (`lib/factory-switch.ts`). Set it on the project's Factory page, which the phone's **Factory** tab and the factory word on the project's row and in the header open, or from the status line in the project chat.

| State | New factory runs | Merge sweep, reconcile | New sessions and threads |
|---|---|---|---|
| Off | none | the tick does nothing | allowed, or held |
| Draining | none | continue; a PR that needs a review run waits | blocked |
| Running | start under the cap | continue | allowed |
| Scheduled | as Running inside the window, none outside it | as Running inside the window; the tick does nothing outside it | allowed, or held outside the window |

The state is read from two files in `<state dir>/<project>/`: `factory` (`on`, `off` or `scheduled`; without one, `"factory"` in `defaults.json` decides) and the pause marker `new-work-paused`. A pause marker over a factory whose tick works reads as Draining. Over one that is Off or outside its window it changes no state and starts no merge sweep: it only holds new sessions, which the sheet sets with **Hold new sessions** and **Allow new sessions**. Draining is refused there, in the sheet and by `POST /api/factory` (409). A hold set outside the window becomes Draining when the window opens.

The sheet also shows when the factory next looks for work, "Next tick in about N min". That is the runner's next run of the schedule that ticks the project (`nextFactoryTick`, `web/server/schedules.ts`): its own `schedules.json` entry, else the built-in `factories` schedule. When the runner does not answer, or no active schedule ticks the project, the sheet says so. An open sheet reads the status again when the tick is due. If the settings changed elsewhere, an untouched form reloads; one with edits keeps them and refuses to save until you press **Reload**. A finished task can start a tick sooner through `wakeOnTasks`.

**Run limit** and **Lanes per run** in the sheet are `concurrency.factoryRuns` and `concurrency.lanes` in `defaults.json`, so they apply to every project. **Save limits** changes only those two and keeps the other [concurrency limits](configuration.md#concurrency). It refuses while `defaults.json` holds an invalid limit, which the write would drop. **Saved** shows beside the control you used, or in a toast when you closed the sheet first. While Temmo restarts (a 502, 503 or 504 without an error of its own, or no answer), the sheet and the Factory page repeat the save for about 20 s and the button says so (`web/lib/ask-server.ts`). The run limit counts from the next tick; a run already started keeps its lanes.

Runs in flight finish in every state. While Draining, their next roles still start, and a factory run calls no new child run. The merge sweep merges approved PRs, but a PR whose run has ended and that still needs a review or a finding cleared waits, because that takes a `review` run and the pause refuses it. A pause does not end a run whose roles hand off in a circle; `temmo pattern cancel <run> "<reason>"` does, paused or not. A project that is on only through `defaults.json`, with no `schedules.json` entry, shows Off because nothing ticks it. A temmo older than these states reads `scheduled` as no switch.

`factory-plan.json` in the same folder holds the window and the daily ceiling (`lib/factory-plan.ts`), both optional:

```json
{ "timeZone": "America/New_York", "window": { "days": [1, 2, 3, 4, 5], "start": "22:00", "end": "06:00" }, "runsPerDay": 8 }
```

- `days` counts from Sunday (0) and names the day the window opens. An end at or before the start closes the next day.
- Times are wall-clock times in `timeZone`, so a window keeps its hours across a daylight-saving change:
  - A start or end the spring change skips is the moment the clock jumps. `02:30` to `05:00` in New York opens at 03:00 that day, and `02:00` to `03:00` does not open.
  - Over the hour the autumn change repeats, the window is one unbroken span from the first pass of its start to the last pass of its end: `01:15` to `01:45` runs 90 minutes that day.
  - An overnight window is one hour shorter or longer that night, and the counted day lasts 23 or 25 hours.
- `runsPerDay` (1 to 500, unset by default) counts the top-level factory runs started since midnight in `timeZone`, from the run records, failed runs included. A start a restart cut before any session opened is the one exception: that run carries `neverStarted` and is not counted. At the ceiling the tick keeps sweeping and reconciling and starts nothing. A run started by hand counts and is never blocked by the ceiling.
- A file temmo cannot read holds new runs, and the status line says why.

### Merge policy

Agents never merge ([ADR 0004](adr/0004-factory-merge-policy-from-main.md)). A scheduled host tick, `node runner/factory-tick.mjs` (`lib/factory-tick.ts`), first puts back as `decided` every building or blocked task whose run is done or failed and whose owner holds no role in a live run (`releaseOrphans`; a fresh claim keeps its task when the run the task still names has ended), so a lane can claim it and continue from that run's `team/<run id>` PR, and messages the PM of each running factory run with the released task ids (`wakeFactoryPm`), since nothing else wakes an idle PM; then it runs the merge sweep (`lib/merge-sweep.ts`) and starts the factory run unless one is unsettled. The sweep re-evaluates every open `team/*` PR into `main` from scratch on each tick, so each push is checked again:

1. A task's progress must record `approved <head sha>`, written by a reviewer of the run named by the PR's branch: `team/<run id>`, a lane branch `team/<run id>--<slug>` that `request_pr` pushed with `branch`, or a `-r<n>` rewrite of either. A reviewer is an address in the run file's `reviewer` instances, one a failover replaced, or the same in a child run the run lists as `run:<id>` (followed three levels deep), so a factory `feature` child's reviewer approves the factory lane's PR. The sweep ignores approvals, findings and resolutions written by any other session, so an engineer cannot approve its own PR. The approval names the exact pushed head: `request_pr` adds no commits, so it is the lane branch's `git rev-parse` sha. A ready PR whose head has no approval (a push after review) goes back to draft. When its task holds a reviewer's approval of another head (the lane gained commits or rebased), the sweep also asks for a re-review once per head: progress `review requested #<n> at <sha>` on the task, and a message `PR #<n> head <sha> lacks an approval from a reviewer; request review` to the PM of the run or of its nearest parent run.
2. No review finding at or above `blockSeverity` may be open. The reviewer records `finding <severity> <id>: <text>`; any reviewer of the run clears it with `resolved <id>` (a replaced reviewer's findings too), so the engineer cannot clear the gate. When an approved head is blocked on open findings, the sweep tells the approving reviewer once per head (progress `findings told #<n> at <sha>`).
   When the PR's run has ended (`done`, `failed`, `ended` or `stopped`), the sweep starts a `review` run on the task instead of asking the PM or telling the approver, once per head, briefed with the head and any open findings; progress `review started #<n> at <sha>: run <id>` makes that run's reviewer count as one of the PR run's, and shadow mode logs `would start review`.
3. Every check on that head must pass (`gh pr checks`).
4. The operator taps Merge or Hold on a task question, `Merge #<n> (<sha>)? It touches <reasons>.`, when the PR changes a `never` path, a test that exists on `main`, a path outside a non-empty `only` list, more than `maxFiles` files or more than `maxLines` lines. A rename is checked on both paths. Reasons on the policy's `noTap` list (shipped: existing tests, config defaults) need no tap: the PR merges and its task's progress says `merged #<n> at <sha> without a tap: <reasons>`. A Merge answer binds to that PR and still counts at a later head, such as after a rebase, while the reviewer approved the new head and it names no reason the question did not; Hold, or a new reason, asks again.
5. The merge runs `gh pr ready` for a draft, then `gh pr merge <n> --rebase --match-head-commit <sha>`, and the task moves to `done`.
6. Every other open `team/*` PR for the same task closes with the comment `Superseded by #<n>`. A PR's task is the task approving its head, else the run file's `taskId`, else the one task whose progress names the PR's link (`/pull/<n>`) or branch, else the one task its run's reviewer approved at any head, else the one task a session of its run owns; a PR whose task is unclear stays open. PRs on other branches are never closed.
7. Each open `team/*` PR stacked on the merged head is rebased onto `origin/main` and force-pushed with a lease. When the rebased diff has the same `git patch-id --stable`, the sweep records `restacked <old> as <new>` and the approval carries to the new head. When the rebase conflicts or the diff changed, it records `dropped approval <old>` and blocks the task, which wakes the PM to reopen or rebuild it.

Before those steps, each tick also cleans up:

- An open `team/*` PR whose diff is already on `main` closes with a comment saying why: every commit has a patch-equivalent on `main` (`git cherry`), or the PR's whole diff has the `git patch-id --stable` of one commit `main` gained since the merge base (a squash).
- When a `team/*` PR's checks on its current head conclude failure, its task goes back to `building` (from `review` or `decided`; a `done` task is left alone) with the progress note `bounced #<n> at <head sha>: failing checks: <names>; failing tests: <names>`. Test names are the `✖` lines of `gh run view --job <id> --log-failed`. The run file's `engineer` (else `builder`) session gets the same failure as a system message. The note is the record, so each head bounces once; a new push that fails again bounces again.

The policy is a repo file, `.temmo/factory/merge-policy.json` (`.ai-collab/factory/merge-policy.json` on older checkouts), read from `origin/main`, never from the PR, so a PR cannot loosen its own gate; a PR that edits it needs a tap.

| Key | Meaning | Shipped |
|---|---|---|
| `mode` | `disabled`, `shadow` (logs `would merge`, `would ask`, `would withdraw`, `would close`, `would bounce`; writes, closes and sends nothing) or `live` | `live` |
| `blockSeverity` | lowest open finding severity that blocks: `low`, `medium`, `high`, `critical` | `medium` |
| `maxFiles`, `maxLines` | blast-radius cap; over it needs a tap | 25, 800 |
| `only` | globs every changed path must match to merge without a tap; empty means any | `[]` |
| `noTap` | reasons that merge without a tap, noted on the task | `existing tests`, `config defaults` |
| `never` | `{glob, reason}` paths that always need a tap | the policy, CI, `.oncebitten/`, goldens, `runner/`, the bus, approval and sandbox code, config defaults, `.harness/` |

To pause merging while the factory runs, change `mode` to `shadow` or `disabled` in a PR. The tick does nothing until `~/.config/temmo/defaults.json` has `"factory": true`; it logs `skipped: factory is off`.

### Factory config per repo

`.ai-collab/factory/factory.json` names the repo's mission file, `{"mission": "MISSION.md"}` by default. The mission file holds the product vision only and names no agents, harnesses or models; the tick passes its path to the PM and CEO in the run task and skips with `skipped: no mission file` when it is missing. Models live on the graph roles above; a project pattern named `factory`, `feature`, `blitz`, `release`, `docs`, `ux` or `scout` replaces the built-in for that repo.

`"stallMinutes"` (default 45) sets the factory tick's stall watchdog (`lib/factory-stall.ts`). A `building` or `review` task is stalled when its owner's session is idle (no turn running or queued) and both the task's last progress and the owner's last turn (`lastTurnAt`) are older than `stallMinutes`. The tick wakes the owner once with a direct message and records `stall: woke <owner> after N min idle` on the task. When the owner is gone (no owned record, ended, or offline), or a woken owner stays idle another `stallMinutes`, the tick tells the factory PM about every such task in one message, once per stall episode. An episode ends when the task gets progress other than the watchdog's own line; the episodes live in `<state dir>/<project>/factory-stalls.json`, beside the factory switch. Before that wake or PM notice, a session that holds a role of a running or suspended pattern run gets its role brief re-sent through the runner (the same delivery as `pattern rebrief`), so a role session that lost its conversation regains its role instead of declining the notice; this happens at most once per session per stall episode, and a failed rebrief is logged and the notice still goes out. The watchdog never changes a task's status and skips an owner in a turn. Each action is one `<schedule>: stall: ...` line in the runner journal.

The same tick wakes an idle lane: a lane session of a running factory run that is idle (no turn running or queued) and owns no `building` task, while at least one `decided` task has no owner and every blocker `done`. The lane gets its brief re-sent, then a message listing up to 5 such tasks and telling it to claim the first in priority order; each lane is woken at most once per `stallMinutes` (`<state dir>/<project>/factory-idle-lanes.json`), and a gone lane is left to the PM.

`"maxOpenPrs"` (default 5, a positive whole number) caps the factory's open pull requests (`lib/factory-pr-cap.ts`). Each tick counts the open `team/*` PRs, drafts included; PRs from forks, whatever their branch name, and PRs on other branches, such as Dependabot's or a person's, do not count. The tick saves the list in `<state dir>/<project>/factory-pr-cap.json`, and a claim reads that file.

- At the cap, a session of a factory run or of its `feature` runs cannot move a new task to `building`; the refusal names the waiting PRs. A task stays claimable when its title, detail or notes name an open PR by number, link or branch, whoever's PR it is, or when the merge sweep matches it to one. The claim reads that text as it is now, with any title, detail or note the claim adds, but a PR opened since the last tick counts only from the next one. So a task that only mentions a PR may pass too. Work already started finishes: its owner, or the feature run of that lane, can also resume it after a block. Those builds may still open PRs, so the count can pass the cap by the number of builds under way.
- A lane that owns no `building` task, and a PM once the tick told it of the hold, may end its turn and wait while the cap holds: it is neither nudged nor failed over, and `patternIdleHours` counts from the end of the hold. A lane still live from before the hold ended is told once to send round over when no task is ready, unless it waits on the operator. A `feature` run's role is told to hand back instead, since no tick wakes it.
- Claims by the operator and by sessions outside a factory run are unaffected.
- Lanes and the PM hear only about tasks they may claim, including started work the tick unblocks. The PM gets one message when the cap starts to hold, when the waiting PRs change, and when the cap lifts.
- While the merge policy is `shadow` or `disabled`, the factory merges and closes nothing: the PM's message says only the operator can lower the count, and the operator gets one notice per change too.
- When a PR merges or closes, the next tick lifts the cap and wakes idle lanes.
- When the PR list cannot be read, the last list counts for 60 minutes; then claims are allowed until a tick reads the list again.
- `blitz`, `antimemetics`, `docs`, `ux` and `scout` runs are not refused in code; the PM's message tells it to start none while the cap holds.

After the merge sweep, the tick reconciles the board (`lib/factory-board.ts`), so work that settled outside the sweep never leaves lanes idle:

| Case | Action |
|---|---|
| A task in `review` or `blocked` whose newest progress link (a PR URL or `PR #N`) is a merged PR | `done`, note `reconciled: <url> merged` |
| A task in `review` whose newest linked PR closed unmerged | `decided` with no owner, note names the branch |
| An open PR linked from a `done` task, or one a newer open or merged PR on the same task replaced | closed with a comment, branch kept; shadow policy logs only |
| An open draft `team/*` PR with no activity for `"staleDraftDays"` (factory.json, default 3) | closed with a comment, branch kept; its task (unless `building`) goes to `decided` with no owner; shadow policy logs only |
| A `blocked` task whose blockers are all `done`, with no open question and no merge-sweep or land hold as its newest note | `decided` |
| A `decided` task whose owner holds no role in a running or suspended run | owner cleared |
| A `blocked` task whose owner is neither such a role nor a live runner session | owner cleared |

`temmo task own <id> none` and `task_update clear_owner=true` clear an owner by hand. A claim refuses a `done` task, and creating an existing id is refused; both errors name the next free id (`scout-2026-12-14-2`), so a second dated run of a template never reopens the first one's task.

Each factory brief ends with a board line read from the task store at send time: counts and ids per open status, and the tasks whose question waits on the operator. The PM's brief also says whether any task changed status since its previous brief (the run keeps a fingerprint in `boardSeen`); an idle round counts toward no scout or direction cadence, and the PM resolves the stall instead.

The PM of each factory run hears which tasks became claimable. Under AFK auto mode, the tick also answers each open task question the mode answers (`autoAnswers` in `lib/mode.ts`; a `merge-sweep` or `land` ask counts as a merge decision, so only `auto all` answers it) with its first option, records it on the channel as an fyi, and the sweep acts on it next tick. Each action is one `<schedule>: board: ...` or `auto-answered ...` journal line.

### Release per merge

`.github/workflows/prepare-release.yml` runs on every push to `main`. git-cliff computes the next version from the Conventional Commits since the last tag (`cliff.toml`); when nothing is releasable (docs, `chore`, the release commit itself) the push run skips, and a manual run still fails loudly. It bumps the manifests, commits `chore(release): vX.Y.Z`, tags, pushes and dispatches `release.yml`. The release commit uses `GITHUB_TOKEN`, which starts no new workflow run.

When `release.yml` has published, its `smoke` job installs `@temmo/cli@X.Y.Z` from npm into a fresh `HOME`, as a user would, checks the installed version and runs `temmo help`. If the smoke fails, the `rollback` job runs `tools/release-revert.mjs vX.Y.Z`. A failed publish skips the smoke and the rollback.

- It reverts every commit the release shipped since the previous tag, newest first, onto `origin/main`. The `chore(release)` version bump stays, so versions only go up. The result is one `revert: vX.Y.Z (post-release smoke failed)` commit.
- It pushes only the `revert-vX.Y.Z` branch and opens a PR into `main` that lists the reverted commits. CI never pushes `main`. A rerun while that PR is open does nothing. If a revert conflicts with `main`, the job fails and asks for a revert by hand.
- Merging the PR is a releasable push. git-cliff counts the `revert:` commit as a patch, so `prepare-release.yml` cuts vX.Y.(Z+1). Drop any revert from the branch that is not the cause before merging.
- A PR opened with `GITHUB_TOKEN` starts no workflow runs. Close and reopen it, or push to it, to run `tests.yml`. The repo setting "Allow GitHub Actions to create and approve pull requests" must be on.

`node tools/release-revert.mjs vX.Y.Z --dry-run` prints the revert path (the commits, the push and the `gh pr create`) and changes nothing. `node --test test/release-revert.test.mjs` runs that path against a scratch origin with a fake `gh`.

## Verify a pattern without launching agents

The graph declares the available moves. A trace supplies the events agents would emit. The product team trace below reaches `done` after the three required handoffs fire.

| Event | Role that emitted it | Next role |
|---|---|---|
| `in vision` | PM | Engineer |
| `built` | Engineer | Review |
| `reported` | Review | PM |
| `task closed` | PM | Done |

`compileTrace` records `enter`, `event`, and `leave` entries using the same transition rules as the runner. A string outcome uses the first live instance. For parallel roles, pass an event with its source instance, such as `{ event: "built", role: "worker", index: 1 }`. Indexes start at 0. The trace refuses outcomes from inactive instances and events after completion.

In a real run, the runner stores the starting graph and checkpoints each step. Once a leave is recorded, recovery can use its result to enter the next role without applying the handoff again. During recovery from an interrupted enter, a first visit's recorded session address confirms launch. For a reused session, an address from an earlier visit cannot confirm delivery of the current brief, so the run fails with the interrupted-enter reason.

A model-based test drives these rules with random advances, overrides, member crashes and runner restarts; see [Verification](verification.md).

`node --test test/factory-trace.test.mjs` traces the factory, feature (including Haiku to Opus escalation), blitz and release graphs; `node --test test/factory-upkeep-trace.test.mjs` traces docs, ux and scout and the factory's calls to them.

`node --test test/pattern-compiler.test.mjs test/pattern-caller-and-revisit.test.mjs test/pattern-workflow.test.mjs` checks graph transitions and restart behavior without model calls. The tests exercise the graph rules and recorded outcomes. Agent output quality is a separate check. [Lean proof proposal](research/dot-to-durable-workflows.md#the-compiler-is-the-part-that-can-be-proved)

## Storage

- Project team: `<project root>/.ai-collab/teams/<name>/team.dot`.
- Global team: `<config dir>/temmo/teams/<name>/team.dot`.
- A project file overrides a global file of the same name. A team file overrides a JSON pattern of the same name.
- Converted once: each `patterns.json` entry in the config directory became a global `team.dot`. The names it converted are recorded in `teams/.migrated.json`, so an edited file is never overwritten. `patterns.json` stays as a backup and is still read for names without a team file.
- Built-in: `lib/team-templates/fix-and-review/team.dot`. A saved file with the same name overrides it.
- Project patterns saved through the JSON API (`createPattern`) stay in the project's `patterns` map in `projects.json`. A team file of the same name shadows the JSON entry, which stays in place.
- Writes take a lock on `projects.json` or the team file and replace the file through a temp file and a rename. A write that finds the lock held fails with "busy; retry".
- Teams stay in the `teams` maps and appear in pattern listings with `source: team`.

## Surfaces

- CLI: `temmo pattern list|show|create|delete|start|runs|status|advance|cancel`. `pattern start` and `pattern cancel` are for the operator's shell.
- MCP: `pattern_list` and `pattern_status` read; `pattern_advance` acts for the calling session; `pattern_start` returns an error to agents (operator-only). In an OpenShell sandbox both reads go to the host through the bus (`POST /patterns/list`, `POST /patterns/status`, `lib/pattern-route.ts`), with the same caller checks as [the task routes](tasks.md#sandboxed-sessions); the sandbox's own state dir holds no runs.
- Chat: `@<pattern> <task>` starts a run; the text after the tag is the task.
- Web, Patterns page (the project's **Teams** view, from Menu):
  - The list has a "New team" button. It opens the editor on the shipped template, renamed to the team name you type.
  - A pattern's page shows its roles, graph, handoffs and runs. "Raw" shows its DOT text. "Edit" opens the editor (project patterns only; built-in and global patterns are read-only, use "Copy to project").
  - The editor shows the DOT text and a graph that re-draws about 300 ms after each edit. A parse or check error shows its line and that source line; the graph keeps the last valid one. Save is enabled only when the text checks. Save writes `team.dot` in the project.
  - Layout: graph above the text on phones, side by side from 1024 px.
  - The check and save go through the `pattern` POST action (`checkDot`, `teamDot`, `team`), with the same same-origin, JSON and sign-in checks as other actions.

## Describe a team in words

A writing agent turns a plain-language request into one `team.dot`; the operator confirms before anything is written.

- "Describe a team" on the Patterns list opens the composer (`#level=patterns&author=1`). "Refine with agent" on a project or global team's page opens it on that team (`&pattern=<name>`), so the agent sees the team as it is now and changes only what you ask.
- A node that runs another team (`pattern="<name>"`) is a link in the team's graph and its role list: click or press Enter on it to open that team's own graph. When any team calls another, the Patterns list draws "How teams call each other", one arrow per call node from the caller to the team it runs (factory → feature, blitz, antimemetics, release, docs, ux, scout); each team in it opens that team.
- The brief carries the `team.dot` rules, the name and scope, the current team, and the operator's messages. It is one start prompt, so it has the same 16000-character cap; the oldest history is dropped first, then the current team is cut, then the request.
- The writing agent answers with one fenced ```dot block. The reply is checked by `checkTeamText`, the same parse and validate a save uses; the draft shows its graph, roles and DOT, and nothing is written.
- The name is what you typed, else the team being refined, else the digraph the agent wrote. A name typed after the draft renames the digraph on save, as the editor does. A name already in use needs the confirm, which replaces it (`authorReplace`).
- Nothing is saved until "Save team". A project save goes through `saveTeamText`; a global save writes `<config dir>/temmo/teams/<name>/team.dot`. A built-in name, a legacy team name, and a save into the other scope are refused, so one file never silently shadows another.
- "Open in DOT editor" carries the name to the editor, where the text stays editable by hand.
- The composer picks the writing harness and model. The prefill is `TEMMO_TEAM_AUTHOR_MODEL` (default `cursor:deepseek-v41-flash-1017-high`). It runs once with the brief as one argv element. When the project cannot run that harness and the operator has not picked one, another installed one writes instead (cursor, claude, codex, opencode), with no model. A failed answer includes the harness's stderr (a usage limit is printed there), and nothing is written.
- Requests go through the `pattern` POST action (`authorRequest` for a draft, `authorDot` to save), with the same same-origin, JSON and sign-in checks as other actions.

## Limits

- A team file cannot be renamed in the editor; save a copy under a new name instead. Deleting a team file is manual: remove its folder.
- The composer renames the digraph to the name you type, so it can save a draft under a name the agent did not use.
- Deleting or copying a JSON project pattern does not take the lock.
- Team names may not collide with a legacy team name.

## Code map

Code lives in `lib/catalog/`: patterns in `patterns.ts` and `pattern-model.ts`, teams in `teams.ts` and `roster.ts`, the projects.json registry in `projects.ts`.

- `dot.ts`: parses and serializes `team.dot`. Node attributes: agent, pattern, count, skill, prompt, fallback, code_mode. Edge attributes: on, kind, required, cap, overflow. Graph attributes: description, max_visits, permission, landing, fallbacks. Parse errors carry the line of the first problem. Serialization writes the canonical form the parser reads back.
- `pattern-model.ts`: pattern validation and the `team.dot` round trip, with no file access. Pattern: named roles (responsibility, harness, model) and handoffs. A handoff is required (the run cannot finish without it) or guidance (`required: false`, the lead may skip it).
- `projects.ts`: `projects.json` read, write and update under its lock.
- `teams.ts`, `roster.ts`: team member lists, team sessions, team create and start. Pattern names are checked in `roster.ts`, so `teams.ts` does not import patterns.
- `patterns.ts`: pattern listing, storage and saves. Legacy teams list as patterns; a bad member lists as `invalid` and does not throw.
- `team-files.ts`: `team.dot` files in the project and global folders. A symlinked `team.dot` is not read.
- `author.ts`: a writing agent turns a chat into a `team.dot`. Its answer is checked with the same parser and validator as a save. A name cannot leave the teams folders.

Lock order: `projects.json` first, then a team file.

## Legacy team roster in the UI

Open a legacy team in the project's **Teams** view to see its member roster. For a project team, **Edit roster** lets you save one harness or harness:model per line. Global rosters are read-only in the UI. Teams also work through `temmo team create|list|delete|start|status`, the MCP `team_*` tools, and `@team` chats. Create new coordination as a pattern.

## Strategist/Architect

Start the project pattern with `temmo pattern start architect "#<task-id> <objective>"` from the host shell. The entry role registers the session identity tag `role:architect`, which you can find with `temmo agents --tag role:architect`.

From the host session, check the [task board](tasks.md#decisions) and include the answer in the run brief. If the decision is pending, keep the run at the Architect role and relay the answer to that session when the operator responds. Builder task snapshots cannot observe host board updates.

The required `brief ready` handoff sends the PM the task ID, objective, scope, constraints, tradeoffs, risks, and acceptance criteria. The PM returns the agreed scope and delivery next steps to the host operator for recording on the task board.

## Review swarm (opt-in)

One reviewer with the `review` skill (`skills/review/SKILL.md`) is the default way to review a change. The built-in pattern `review-swarm` (`lib/team-templates/review-swarm/team.dot`) is an alternative the operator starts: `temmo pattern start review-swarm "<pushed branch, head hash, acceptance criteria>"`. No template, schedule or merge sweep calls it. It costs several times one review, and no measurement yet shows that it finds more.

| Role | Model | Job |
|---|---|---|
| `lead` | Opus 5.6 | Sets the base, head and test command; joins the three reports, checks each blocking finding, and decides `fix` or `clean` |
| `checker` (3) | Opus 5.6 | Review the same head side by side, each with its own focus: behaviour, effects outside the diff and security, tests and docs |
| `fixer` | Opus 5.5 | Adds a failing test per blocking finding, fixes it, and lands the branch as a PR |

`scope` and `fixed` are broadcasts; `reviewed` is a fan-in, so the lead wakes once per round. A fan-in hands on only the last note, and notes are cut to 1,000 characters, so each checker writes its full report to `review-swarm/<head>-<instance>.md` in the run checkout's git directory and the lead reads all three. Those files go with the sandbox; the lead's last reply in the run view holds the joined verdict. `fix` has a cap of 3; a fourth suspends the run for the operator.

Fixes land on `team/<run>`. When the task names an existing PR, the first fix opens a second draft PR and leaves the named one unchanged.

The run never merges, and its reports are no approval for the merge sweep, because no role is named `reviewer`.

## Anti-Memetics Division

The built-in pattern `antimemetics` (`lib/team-templates/antimemetics/team.dot`) removes what the repo no longer needs: dead code, stale or duplicate rules (oncebitten and prose), unused functionality and redundant tests. The factory PM calls it after each blitz; start it alone with `temmo pattern start antimemetics "<scope, or the whole repo>"`.

| Role | Model | Job |
|---|---|---|
| `head` | Opus | Ranks candidates by lines removed, with the search that proves no use. Removes one item per commit with its imports, docs and tests that only covered it; runs typecheck, lint, `oncebitten check` and the touched tests; lands with LAND_FINISH. |
| `reviewer` | Opus | Repeats the evidence search, re-runs the tests, declines if anything still uses the item or a kept assertion weakened. |

Its goal is to remove code. Removing user-facing functionality waits for the operator's answer on the task board; everything else is removed without asking.
