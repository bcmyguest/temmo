# Tasks

The project task list is a store outside git: `$XDG_DATA_HOME/temmo/tasks/<project>.json` (default `~/.local/share/temmo/tasks/<project>.json`). One file per project, shared by every checkout and worktree. `docs/feature-requests.md` is a committed snapshot rendered from the store with `temmo task render`. Change tasks through `temmo task` or the MCP tools, not the markdown.

## Store

`{"v": 1, "tasks": [...], "outcomes": [...]}` (`outcomes` optional, see [Outcomes](#outcomes)). A missing file reads as no tasks. An invalid file fails the CLI and MCP calls, and the UI shows the error. Writes take a lock, validate, then rename a temp file over the store.

| Field | Type |
|---|---|
| `id` | slug: lowercase letters, digits, single hyphens, at most 40 chars |
| `title` | 1-300 chars, no line breaks |
| `status` | `open`, `decided`, `building`, `review`, `blocked` or `done` |
| `priority` | optional `P0`-`P3`; a missing priority sorts as `P2` |
| `detail` | optional text, at most 2000 chars, no line breaks |
| `blockers` | ids of tasks this one waits on; each must exist, no cycles |
| `owner` | optional session address, `peer#16-hex-label`, e.g. `claude#0123456789abcdef` |
| `run` | optional run id: 6-32 lowercase letters or digits |
| `progress` | `{at, by, text}` entries, `at` in epoch ms, text at most 500 code points; a longer note is stored as several entries in order with the same `at` and `by`. `wholeNotes` in `lib/tasks.ts` joins them, so `temmo task show`, `task_list` and the board show one note |
| `question` | optional decision for the operator: `{text, by, at, options?, answer?}`; text one line, at most 500 code points; up to 6 options of 80; `answer` is `{text, by, at}` |
| `review` | optional build review packet on a task in `review` ([Builders](builders.md#review)) |
| `now` | optional: what happens on the task right now, replaced in place ([Now](#now)) |
| `created`, `updated` | epoch ms |
| `seen` | optional document field `{ shipped: { at, by, pending? } }`: when the operator last checked in; Home's Shipped strip and the Tasks Shipped view count builds accepted after `at`, plus those whose commit is in `pending` (accepted by then but not yet on `origin/main`, at most 200) |

## Backends

Lib: `lib/tasks.ts`. Every backend offers `list`, `get`, `add`, `update`, `addProgress`, `remove` and `replaceAll`. Only `file` exists. A project picks its backend with `"tasks"` in its `projects.json` entry; the default is `file`. A GitHub Issues or Linear backend would implement the same methods.

## CLI

```
temmo task list [status]                 every task by priority; a status filters
temmo task show <id>
temmo task add "<title>" [--priority P0|P1|P2|P3]
temmo task set <id> status=<status>      (also title=, detail=, run=, priority=)
temmo task block <id> <blocker-id>
temmo task progress <id> "<text>"
temmo task ask <id> "<question>" [--option <choice>]...   a decision for the operator; --clear removes it
temmo task own <id> <address>
temmo task remove <id>                   deletes a task no other task is blocked on
temmo task render                        rewrites docs/feature-requests.md
temmo task import <file>                 a feature-requests.md table or a store .json; runs once
temmo task outcomes                      open outcome requests as JSON
temmo task propose-outcome <id> "<title>"...   one to three task titles for a requested outcome
temmo task report-outcome <id> pass|fail "<evidence>"
temmo task help                          every task command; any command also takes --help
```

A bare `temmo task --help`, or `--help` after any subcommand, prints usage instead of becoming a title argument.

`task import` refuses when the store exists. The migration from the in-repo `.ai-collab/tasks.json` and the docs table is one import into an empty store; the snapshot is then `task render`.

`task render` replaces only the table between `<!-- tasks:start -->` and `<!-- tasks:end -->`, so prose outside the markers stays. Without markers it writes the full document.

Import reads the status word of a status cell only when it ends the cell or precedes a separator (`;`, `:`, `,`, `(`). A cell without a status word imports as `done` with the whole cell as `detail`.

## MCP tools

- `task_list` searches the store instead of returning it whole (`listTasks` in `lib/surfaces/task-view.ts`). Results sort by priority, then status.
  - No arguments: compact rows of every task not `done`: id, title, priority, status, owner, run, blockers, `last` (the last progress line, cut to 160 characters), `asks` (an unanswered question) and `review: true` when a packet waits. `total` gives the match count.
  - `status`: only that status; `status: "done"` or `include_done: true` brings done tasks back.
  - `query`: every word must appear in the id, title or detail (case-insensitive), at most 200 characters.
  - `limit`: rows returned, 1-200, default 30.
  - `ids`: up to 50 ids, returned in full (detail, progress, question, review packet); the other arguments are ignored. `temmo task show` reads through it.
- `task_update` (`id`, plus any of `priority`, `status`, `title`, `detail`, `run`, `owner`, `block_on`, `progress`, `now`, `ask` with `options`, `clear_question`, `create`): one change; the result returns the task. `progress` is kept whole up to 20,000 characters; past that the first 20,000 are stored, and the result and the last entry say how many were not. `create: true` adds the task with that `id` first, in the same write (title defaults to the id) and is refused when the id exists; it is how a sandboxed factory session files `scout-<date>` or a `docs: <gap>` task. `owner` set to your own address with `status: building` is a claim: one write under the store lock that is refused while another owner holds the task in `building` or `review`, so two factory lanes or two factory runs never take the same task. Setting `owner` to another address is a reassignment and is not checked.
- `reserve_paths` (`glob`, `mode` `exclusive` or `shared`, `reason`, optional `ttl_minutes` 1 to 1440, default 30): reserves a path glob for your session so parallel lanes do not edit the same files. An `exclusive` reservation is refused while an overlapping reservation from another session is active; a `shared` one is refused only by an overlapping exclusive reservation. The refusal names the holder's address, the holder's glob and the reason. Globs are checked by their literal leading path, so `src/**` and `src/lib/x.ts` overlap; `src/a/*.ts` and `src/b/*.ts` do not. The result returns the reservation's `id`.
- `release_paths` (`id`): releases one of your reservations. Only the holder can release it.

## Sandboxed sessions

An agent in an OpenShell sandbox has its own `HOME`, so `openTasks` there would open an empty file the host never reads. When `OPENSHELL_SANDBOX` is set (the signal `list_agents` uses), `task_list`, `task_update`, `send_to_all` progress and the CLI's `list`, `show`, `add`, `set`, `block`, `progress`, `ask` and `own` go to the host through the bus instead (`lib/task-route.ts`). The bus process opens the host store with its own environment and is the only writer for sandbox callers; each write takes the store lock like a host write. `remove`, `render`, `import` and the outcome commands run on the host only and fail in a sandbox. Host sessions keep opening the file directly: the CLI and MCP tools then work while the bus is down.

| Route | Body `args` | Answer |
|---|---|---|
| `POST /tasks/list` | `task_list` arguments | the `task_list` result |
| `POST /tasks/update` | `task_update` arguments | the `task_update` result |
| `POST /tasks/reserve` | `reserve_paths` arguments | the reservation |
| `POST /tasks/release` | `release_paths` arguments | `{released}` |
| `POST /tasks/add` | `title`, optional `priority` | `{task}` |
| `POST /tasks/progress` | `text` | `{owned, recorded}`: building tasks the caller owns, and how many took the note |

The body is `{project, peer, args}`, and `args` carries the caller's `session` label. The bus checks the bus token, then `args` against the tool's input schema (400), then that it serves `project` (404) and that the project's host registry lists `peer#session` (403); the runner records every session it starts in OpenShell there. Progress and question authors are that address, so a caller acts only as a session registered in that project. The bus token is shared, so the check binds a caller to a registered session of the project, not to one process. A store refusal (unknown task, cycle, blank note) answers 422 with the same message the host tool gives.

Builders keep the task tools denied (`lib/builder/policy.ts`): their supervisor owns the task's status, and a builder reads its task from the staged shim.

## File reservations

Reservations are advisory. They live on the task document as `reservations` (`lib/reservations.ts` holds the rules; `lib/tasks.ts` writes them under the store lock). A reservation stops blocking when its `expiresAt` passes; no one has to release it, and every check reads the clock. A release removes it at once. A refused reserve writes nothing. `task_list` adds `reservations` to each `building` task row whose owner holds active reservations, so the board and the lanes see what is claimed. Nothing stops an edit to a reserved path: the refusal is the coordination, and the merge sweep still catches what slips past it.

## Decisions

An agent that needs the operator to decide puts a question on the task (`task ask` or `task_update` `ask`), optionally with choices. The Agenda shows it under **Waiting on you**, as does the [Decisions page](phone-ui.md#decisions), and every waiting count includes it. The operator taps a choice or types an answer; `POST /api/decide` (`{project, id, answer}`) stores it as `question.answer` plus a `Decision: …` progress line. No agent turn runs: the next agent run reads the answer from `task_list` and clears the question with `clear_question` once it has acted.

## Outcomes

**Menu → Project actions → Request an outcome** in the phone UI files an outcome with one acceptance check. An agent answers it with `task propose-outcome` (one to three distinct task titles); the operator approves, which adds those tasks as `decided` with the outcome and check in their detail. Once every linked task is `done`, `task report-outcome` records pass or fail with evidence, and the operator accepts a passing result to close the outcome. `lib/tasks.ts` `outcomeStep` holds the state machine: `requested`, `proposed`, `approved`, `closed`. A task linked to an outcome cannot be removed.

## Progress from agents

`send_to_all` with `progress=true` from a session appends its text to each `building` task that session owns. The attach runs after the post and does not delay the result. The text is recorded whole. The result carries a note when the session owns no building task.

## Now

`now` (`lib/task-now.ts`) holds two parts, each replaced in place. Neither adds a progress entry nor moves `updated`.

| Part | Fields | Written by |
|---|---|---|
| `work` | `by`, `step`, `text`, `at`; `head`, `failure`, `turn` where known; `pid`, `start`, `where`, `until` while it runs; `next`, a handoff that came meanwhile | a claim (build started), the recorded verify, a pattern run's handoff to or from its `reviewer` role, a merge |
| `line` | `by`, `text`, `at` | `task_update now="running the tests"`, from the task's owner, a session of its run or review, or the operator; else the runner, when a turn ended with nothing written: the turn's last commit, check or edited file |

- Running work ends for a reader when `until` passes (10 minutes, renewed every 5, at most 60 in all). A reader on the same host and in the same pid namespace (`where`) also checks that process `pid` lives and started at `start`.
- A line is one line of plain text, cut at 80 characters. The same line twice writes the store once.
- A new status or owner drops the line and finished work; a failure stays through review and blocked. A done task keeps no `now`.
- The store document stays at `v: 1`. A Temmo version from before this field keeps it unread and unchanged.

## Check-in: what shipped

A build is shipped when its review packet carries a `decision` of `accept` and its commit is an ancestor of `origin/main` (`web/server/shipped.ts`). Accepting a packet does not by itself ship it: a packet awaiting a decision, one returned, and one accepted whose commit has not reached `origin/main` all stay out. Each shipped build names its commit, branch, file and line counts and the packet's criteria and check. **Mark seen** writes the document's `seen.shipped` through `POST` action `shipped-seen` (per project); the next check-in counts builds accepted after it, and with no `seen` every shipped build counts. A build accepted before Mark seen whose commit had not reached `origin/main` yet is kept in `seen.shipped.pending`, so accept, Mark seen, then land still shows it once it lands; the next Mark seen drops commits that have landed. Home's Shipped strip and the Tasks view both read that one cut-off on the server. The board snapshot carries `shipped` and `seen` beside `tasks`, so the Tasks view needs no extra request.

## UI

The project view has a Tasks entry in the sidebar. The tab has four views:

- **Agenda** (the default): what waits on the operator, then tasks in progress, blocked, in the backlog and done. See [Task board](phone-ui.md#task-board).
- **Board**: columns Open, Ready (stored `decided`), Building, Review, Blocked, Done, stacked on a phone and side by side from 768 px, with a status filter. Each card shows a priority badge, the title, id, detail, owner with online or offline, run, blockers and the last progress line with its age; cards in a column are sorted by priority. Tap a card to open the composer with `#<task-id> ` already entered. A `#task-id` link in chat routes to the task owner, else project chat. A task link in a message opens the matching card.
- **Graph**: tasks as nodes, blockers as arrows, colour by status; done tasks collapse with a button. Under 600 px the graph is one node per row, in dependency order, with arcs in a left gutter. From 600 px it flows left to right, and an arrow that skips a layer routes around the nodes in between. The layout is `web/lib/task-graph.js`, self-contained, so a team-graph renderer can replace it.
- **Shipped**: builds that shipped since the operator last checked in, newest first, each row naming the task, its commit and branch, its file and line counts and the packet's criteria; **Mark seen** moves the cut-off to now. See [Check-in: what shipped](#checkin-what-shipped).

The store file is polled once a second, so CLI and agent edits reach open views. The UI resolves each project's backend when it starts watching the project, so a changed `tasks` setting in projects.json takes effect after a UI restart.

## Limits

- The team run link opens the run's active session; there is no run page.
- The 600 px-and-up graph scrolls sideways when its layers are wider than the screen.

## Builders

`temmo builder start --task <id> ...` implements a task in its own OpenShell sandbox and sets the task `building`, then `done` or `blocked` when the builder exits. See [Builders](builders.md).
