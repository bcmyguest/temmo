# Threads

A thread is the operator's main UI object: one conversation, one worktree and branch, and every session working in that worktree. A thread belongs to no single agent. The operator's sessions, spawned children, a later lead and pattern-run members share it.

## Data model

Threads live in the bus's Postgres schema (`bus` on the live machine), next to `events` and `files`. `openPostgresBusStore` (`lib/bus-postgres.ts`) creates them on open, under the same advisory lock as the other tables, with `IF NOT EXISTS` DDL. The SQLite and memory bus stores have no threads: their `/threads` routes answer 404, and the UI shows no thread list.

```mermaid
erDiagram
  threads ||--o{ thread_sessions : "has"
  threads ||--o{ thread_prs : "stacks"
  threads ||--o{ threads : "parent_thread_id"
  threads ||--o{ events : "thread_id"
  threads {
    text id PK "th_ + 16 hex"
    text project
    text title
    text worktree "absolute path; the project root for a folder thread"
    text branch
    text base_ref
    text parent_thread_id FK "nullable: a child thread"
    text lead_session "nullable session address"
    text pattern_run "nullable: the pattern run this thread holds"
    text status "active | snoozed | settled | archived"
    text purpose "what the work is for, one line; NULL when no start stated one"
    text closed_reason "merged | quiet | reopened; NULL when the thread never closed by itself"
    text title_source "auto | operator; NULL on rows from before the column"
    boolean pinned
    bigint created_at "ms"
    bigint updated_at "ms"
  }
  thread_sessions {
    text project PK
    text session PK "address peer#label"
    text thread_id FK
    bigint joined_at "ms"
  }
  thread_prs {
    bigserial id PK
    text thread_id FK
    int position "0 is the bottom of the stack"
    int number "nullable"
    text url "nullable; number or url is required"
    text head
    text base
    text state "draft | open | merged | closed"
    bigint created_at
    bigint updated_at
  }
  events {
    bigserial id PK
    text topic
    text thread_id "nullable; set on operator messages sent in a thread"
  }
```

Session records stay where they are: JSON files in `<stateDir>/<project>/registry/` and the runner's owned records. `thread_sessions` joins a session address to its thread; a session has at most one thread per project. A session that changes project keeps a record and a thread in each, since each project's thread holds that project's work; the older one's sidebar row and agent chip read **now in project \<name\>** (`markMoved` in `web/lib/fleet-threads.ts`).

`events.thread_id` has no foreign key. The bus prunes events after its retention window, and a message must not block deleting a thread. The message envelope carries the same id as `threadId`, so stream readers see it without the column.

## Status

The stored status holds only what the operator sets: `active`, `snoozed`, `settled`, `archived`, plus the separate `pinned` flag. The sidebar derives the shown status from the live session cards (`web/lib/threads.js` `threadStatus`):

| Session states in the thread | Shown status |
|---|---|
| any `waiting` | `waiting` (waiting on the operator) |
| else any `working` | `working` |
| else, nothing happened for a day | `settled`, when the stored status is `active` |
| else no listed session online | `settled`, when the stored status is `active` |
| else | the stored status |

The runner keeps a finished session online so its next message can wake it, so an online session alone does not make a thread active. The day runs from the newest of the thread's `updated_at`, the operator's last post in it and its sessions' last activity.

### Closing

A finished thread leaves the active list by itself. It is archived, nothing is deleted, and `closed_reason` says why; the row in the Archived group reads:

| Reason | Row | When | Where |
|---|---|---|---|
| `merged` | Merged | every pull request of the thread is merged or closed, and at least one merged | the UI server, every 5 minutes (`web/server/thread-closing.ts`) |
| `quiet` | Quiet for a week | nothing happened for 7 days | the runner's daily sweep ([Archive idle threads](#archive-idle-threads)) |

Both run only while `defaults.json` sets `"archiveIdleSweep": true`. Four things hold a finished thread open, whichever way it would close (`lib/closing-hold.ts`): it is pinned, somebody asked to be told when it finishes, it waits on the operator, or it is unread. It closes at the next pass after the operator has dealt with it. A helper shows no unread mark for its own runs, so only an unread post in its channel holds it. The daily sweep counts posts alone: the bus keeps run events for less than the period.

Neither closes what was finished before threads closed by themselves here. The first start of the UI server or the runner records the moment in `closing-since.json` under the state dir, and later starts keep it. A merge counts by its GitHub merge time, a quiet thread by the day its quiet period ended. A lost or damaged file starts again now, so old threads stay open. The operator closes older ones with the [Backfill](#backfill).

A merge does not close a snoozed thread, one whose pattern run is not finished, one with a session or helper that works, waits, is held or did anything in the last 10 minutes, or one with a failure nobody opened. Its finished helpers close with it, held and snoozed ones excepted.

The pass finds a thread's pull requests with one `gh pr list` per project: by a number already on the thread, else by exact branch. The branch is the one its worktree is on, read from `git worktree list`, and those of its sessions' worktrees; a branch stored on the thread counts too, and a pattern run also owns `<branch>--<lane>`. `main`, `master`, a fork's branch, a merge from before the thread, and a branch of the project folder that two open threads share never match. Found pull requests show on the row; recording one does not move the thread. A project `gh` cannot read is tried again after an hour.

New activity brings a closed thread back as `active`: a post in its channel, a session that joins it or works again, a new session in its worktree or pattern run, a helper that starts or works for it, or **Unarchive** in the row's menu. It then carries `reopened`, so the same merge does not close it again; a new pull request or a quiet week does. A thread the operator archived has no reason and stays archived.

A snoozed or archived thread whose session asks a question shows `waiting` again, so a blocked agent never hides. An AFK hold has nothing to answer, so the thread keeps its stored status and its row says **AFK hold**.

The sidebar's **Waiting on you** group sits at the top, above Pinned, and holds every thread with a session that waits on the operator (`web/lib/thread-groups.ts` `needsYou`): a `waiting` session, any open question or approval card (a usage-limit card included, an `ask_question` without IMPORTANT too, a view-only terminal approval too), or an unanswered task question the session asked or whose task it owns. It wins over pinned, snoozed and archived; the thread returns to its usual group once answered.

## Assignment

The thread store's `sync` (`lib/threads.ts`) gives every unassigned session a thread. It runs in one transaction under an advisory lock and assigns only sessions without a `thread_sessions` row, so a second run assigns nothing; it also gives a thread without a worktree the folder of its first session. Parents go before children.

| Session | Thread |
|---|---|
| has a `parent` with a thread, and runs in that thread's worktree | the parent's thread (spawn_agent children, native child sessions) |
| has a `parent` with a thread, in another worktree | a child thread for its worktree, `parent_thread_id` set |
| has a `parent` whose thread is in another project | by the rows below, in its own project; a thread opened for it has `parent_thread_id` set to the parent's thread ([Helpers](#helpers)) |
| belongs to a pattern run (owned record `patternRun`) | the run's thread, found by `pattern_run`, unless the operator archived it |
| runs in a worktree under the project (`.claude/worktrees/<name>`) | the oldest thread with that worktree path that is not archived, else the newest that [closed by itself](#closing), else a new one |
| runs in the project root | a new thread of its own |

A thread the operator archived stays archived: a new session in its worktree starts a new thread rather than hiding in the collapsed Archived group. `moveSession` takes the same advisory lock, so a sync that read the members before a move cannot write its assignment over the move, and it clears `lead_session` on the thread the session leaves.

Sessions in the project root do not share one thread: the main checkout holds unrelated work, and one thread for all of it would list every folder session together.

Callers:

- The bus runs `sync` for every registered project on open (`scripts/temmo-bus.mjs`): the backfill.
- The UI server posts unassigned sessions to `POST /threads/sync` when a project's registry changes, so hook-recorded sessions get a thread within one change.
- A UI start creates a thread titled from the first prompt's first line (60 characters; `Untitled` without a prompt) and attaches the new session, or attaches it to the `thread` the request names. A start in a thread runs on the thread's worktree at the default place, as a tag posted there does: a runner session in OpenShell with full access (the default `startPlace`), or on the host in the worktree when `startPlace` is `folder` or `worktree`, or you allow it where there is [no sandbox](phone-ui.md#when-there-is-no-sandbox). A chat tag posted in a thread (`@pi …` with the thread's composer open) starts its session in the thread's worktree and attaches it to that thread, so a tag inside a thread never opens a new one. Like a tag outside a thread, it takes the default place: with OpenShell (the default `startPlace`) it is a runner session in OpenShell on the thread's worktree, with full access; with `startPlace` `folder` or `worktree` it runs on the host there. A Codex, Cursor or OpenCode start in Agent mode is a runner session (`web/server/ui.ts` start action): the chat and thread show its replies and failures, and Stop works. Claude starts and Plan or Ask starts stay one-shot CLI runs.
- An operator message sent with `thread` carries `threadId` in its envelope and `thread_id` on its event row.

### Helpers

A thread is one piece of work. An agent that another agent starts helps with that work, so its thread shows inside the thread it helps, in any project.

- `sync` looks up the parent's thread in every project (`lib/thread-parents.ts`): the one in the session's own project first, else the one the parent joined last. The helper's thread stays in the project whose code it works on. It keeps its worktree, branch, diff, pull requests, channel, permissions and unread state there; `parent_thread_id` is the only link across projects. No session gets a membership row in another project.
- A parent without a thread, a session without a parent, and a thread the operator started leave the thread top-level. So does pinning it.
- The UI server links the threads of every open project (`linkHelpers` in `web/lib/helper-threads.ts`): a helper's row carries `parent`, the first thread up its chain; that thread carries `helpers` (20 at most, busy ones first) and `helperCount`.
- A helper leaves the thread lists, Home, the live line, the composer's thread picker and the unread count. A thread whose helper works counts as working. A crashed helper shows as **1 helper failed** on its parent's row, in the sidebar and in the list of every project, until the operator opens the helper after the failure or it runs again; opening the parent does not clear it. Under a parent with no row, the failed helper keeps its own.
- A helper that waits on the operator keeps a row of its own in **Waiting on you**, which names the thread it helps, until it is answered.
- A project's **Helpers** group, shut at first, holds the helpers whose parent's thread is in another project, archived or not open. Archived helpers stay in the Archived group.
- **Archive inactive** leaves a thread while a helper of it works or waits.

## One branch per thread

A thread lands as one branch. Every `spawn_agent` child runs in OpenShell with a host worktree its sandbox syncs (spawn spec, answer 6). A child spawned without `worktree` shares its parent's thread: the runner cuts that worktree from the branch checked out where the parent runs now (its owned record's cwd, else its registry entry, which hooks keep current) and records it as `spawn.mergeInto` on the child's owned record (`runner/runner.ts` `parentCheckoutBranch`, `lib/thread-branch.ts`). The parent on `main`, a detached HEAD or outside git gives the child a branch from the default base, as before.

A child spawned with `worktree: true` is separate work: `spawn_agent` sends `ownBranch`, the runner gives it a branch from the default base and no `mergeInto` (naming both is refused), and its commits stay on its own branch. Like a child with no merge target, it lands each turn's sandbox commits on that branch ([Landing from OpenShell](#landing-from-openshell)) and opens its own PR with `request_pr` ([approvals](approvals.md#from-a-runner-owned-session)). Merging a separate task into the parent's branch put unrelated commits on it (a rebrand study on `docs/demo-gif-plain`), so the merge stays only for children that share the thread.

For a child with a merge target, after each successful run the runner first copies the sandbox's commits to the child's host worktree with the session handle's `syncBack` (the same copy as land finish, for Claude, Codex, Cursor and OpenCode alike). It refuses uncommitted sandbox work, so the sandbox clone and the host branch never diverge; the report line is then `not merged: commit your work in the sandbox first`. The close still lands the work, and finds nothing new when the last run's copy already did. With new commits, the runner rebases a detached copy of the child's branch onto `mergeInto` and fast-forwards `mergeInto` to it: by `git merge --ff-only` in the worktree that has it checked out, else by `git branch -f`. The child's own branch keeps the history its sandbox clone has, so the next copy back still fast-forwards; the rebase drops commits an earlier merge already put on `mergeInto`. A host worktree child (`place: "worktree"`, which no `spawn_agent` child gets now) rebases its own branch instead. A rebase an earlier merge left behind (a restart cut it) is aborted first. The first line of the parent's report says what happened:

| Case | Report line |
|---|---|
| merged | `merged <n> commits from <child branch> into <branch>` |
| conflict | `not merged into <branch>: <child branch> conflicts with it in <files>; both branches are unchanged` |
| uncommitted edits in the child | `not merged into <branch>: <child branch> has uncommitted changes; commit them` |
| the parent's checkout refuses the fast-forward | `not merged into <branch>: its checkout at <path> refused the fast-forward …` |
| nothing new | no line |

`main` and `master` are never a merge target; the operator lands the thread's branch.

## Landing from OpenShell

An OpenShell session that is not a builder, a pattern member or a spawned child with a merge target (those land their own way) has a host worktree on its own branch. When each turn ends, the runner copies the sandbox's new commits to that branch (`syncBack` with `commitsOnly`, `lib/sandbox-claims.ts` `landCommits`): the sandbox bundles what is new since the host worktree's HEAD, only that bundle comes down (a clone with its history runs to gigabytes), and the host fast-forwards. Uncommitted work stays off the branch; a side ref keeps it ([Saved work](#saved-work)). The session reports running, and its stop row waits, until that copy finishes or fails, so idle means the host worktree is current; input sent meanwhile queues. The session's timeline then says `landed <n> commits from the sandbox on branch <branch>; open its PR with: temmo land request <branch>`, and the operator lands the branch by name like any worktree session's, or the agent calls `request_pr`.

The copy takes the sandbox clone's `HEAD`, whichever branch is checked out there, so a branch the agent made inside the sandbox lands on the host worktree's branch under the host's name. Commits on a sandbox branch that is not checked out when the turn ends do not.

Every OpenShell session but a builder gets one line on its first prompt, and on the prompt after a pad restart: "This sandbox has no git remote: commit your work; use fetch_origin to rebase on origin/main; call request_pr with your test proof to push your branch and open its PR." (`SANDBOX_GIT_NOTE`).

If the host worktree moved on (a commit the sandbox lacks) or cannot fast-forward, the turn says `not copied to the host worktree yet: <reason>` once per reason, and the commits stay in the sandbox until the close, which keeps its download of the clone when it cannot fast-forward either.

## Saved work

When a turn of an OpenShell session ends, a failed one too, the runner saves the sandbox clone's commits and uncommitted edits on the host as `refs/temmo/saved/<session label>` (`lib/saved-work.ts`, called by `runner/turn-end.ts` `saveTurn`). Uncommitted edits are one commit on top of the clone's `HEAD`. The save uses a scratch index and object folder under `/sandbox/out`, so it changes nothing in the clone's branch, index, `.git` or files, and on the host it writes only that ref and its objects. It skips what `.gitignore`, the clone's `info/exclude` and the host's global excludes ignore. Builders are not saved, and neither is a turn cut by a runner restart, whose resumed turn saves instead.

The owned record holds the last good save in `saved` (`ref`, `sha`, `base`, `commits`, `files`, `names`, `at`) and the last failure in `saveFailed`, which the next good save clears. A spawned child's report starts with what was saved and the `git diff` command that reads it, or says that the turn's work may be only in the named sandbox. Saved refs stay until you delete them: `git update-ref -d refs/temmo/saved/<label>`.

`spawn_agent` with `continue`, `temmo spawn --continue <session>` and the `continue` field of the runner's `POST /v1/sessions` start a new session from another OpenShell session of the project, dead or alive (`runner/continue.ts`). A live one gets one more save, for at most 10 seconds. The new session has its own worktree and branch at the saved commit, and its own sandbox, because the shared one may be the one that died; its worktree name ends in `-box-<key>`, which names that sandbox (`lib/session-box.ts`). Its first prompt adds the earlier task and last report. The old session, its worktree and its sandbox stay. The new child merges into the parent's branch only when the old one did and the parent still has that branch checked out; `worktree: true` keeps it on its own branch. The start is refused for a builder, a session that ran on the host (the error names its folder) and one with nothing saved, and the sandbox cap applies.

A model connection that drops ends the turn with an error, and the child waits for its next message: the runner retries no failed turn.

## Compare attempts

One task can go to two or three agents at once (**Add another agent** on the new thread screen). Each agent is an *attempt*: the same prompt, the same resolved commit, its own OpenShell sandbox and its own branch `compare/<thread>-<n>`, all in one new thread. `POST /api/compare` with `op: "start"` (`web/server/compare-start.ts`) resolves the base to one full commit, checks the sandbox once for all attempts, makes the thread, answers, and then starts the attempts one after the other. A refused start leaves the others running and its card says why.

- **Sandbox.** Without a usable sandbox the start is refused with the reason, and the screen shows the usual no-sandbox choice once for all agents. A card's place comes from the session's own record (`place`), never from the request.
- **No talk between attempts.** The runner drops a message from one attempt to another (`rivals` in `lib/attempts.ts`), and attempts do not listen to the thread's channel. An attempt's session carries `TEMMO_ATTEMPT`, its messages carry the same stamp, and `inbox`, `wait`, `thread_messages` and `channel_history` leave a sibling's out (`lib/attempt-mail.ts`). The filter runs in Temmo's reader inside the session: the bus has one token and cannot tell callers apart, so a raw bus read is unfiltered. Sessions an attempt spawns, and Codex or OpenCode run without a sandbox, carry no stamp.
- **Posts.** The thread's composer reaches the attempts and nobody else: all of them, or the one picked above it. The server enforces it (`attemptAddresses`), so an `@` or `#` tag in the text brings in no other session. Each post is kept on the comparison with the attempts that got it (`followUps`, `lib/compare-follow-ups.ts`), and so is an operator message in an attempt's own chat, until one attempt is kept. Cancelling or editing a queued copy changes the record too. A message typed in a terminal is not kept. The Compare screen has **Send a follow-up** beside the choice: it opens this same composer in the choice's place, and after sending the screen says to whom it went and that Compare returns when the agents stop. When the compared attempts did not all get the same follow-ups, one line above the table says who got what (`unevenLine`).
- **Storage.** One JSON file per comparison, `<state>/<project>/comparisons/<thread id>.json` (`lib/comparison.ts`): the prompt, the operator's follow-ups, the commit, and each attempt's agent, branch and start state. What a session does now is read from its record and never stored.
- **Names.** `runNames` in `lib/run-names.ts` names every attempt, and the cards, Compare, the composer, the agent chips, the chat header and phone notifications all read that name.
  - *What differs.* The name is the model ("Opus 5.6"). Attempts that share it also say what sets them apart, in this order: the harness ("Opus 5.6 in Grok"), the variant in the model id ("Opus 5.6 thinking high"), the provider, and last a number ("Opus 5.6, run 1").
  - *No model picked.* Such an attempt is "Claude default model" until all have stopped for the first time. Then the model its session reported (`turn-usage.jsonl`) names it, once and before Compare opens. An alias without a version ("opus") gets its version the same way. After that no name changes, also not when a session changes its model. A harness that reports no model leaves "default model".
  - *Older comparisons* keep the names they were saved with ("Claude 1"), because their stored reviews use them.
  - *Short names.* A name over 24 characters also gets a short one for buttons, chips and table headings: the middle of the model goes, what sets the attempt apart stays, and no two attempts share one.
- **Compare.** When all attempts have stopped, the thread's **Compare** button opens its tabs over it (`#…&level=thread&thread=…&tab=compare`, `code` or `try`). `GET /api/compare?part=work` reads each finished attempt's change from git (`lib/attempt-work.ts`): the shared starting commit against its saved commit (`refs/temmo/saved/<label>`), else its branch; without a sandbox, against its worktree. An attempt shows "saving its work" until that save is done, at most 60 seconds. A diff over 400 changed lines is counted but not drawn.
- **Checks.** The operator writes the project's check commands in the Compare tab, one per line, at most 10; `<state>/<project>/check-commands.json` keeps them, never the repo, where an attempt could change them. Without commands nothing runs; the form offers the install, lint, typecheck and test scripts of the starting commit's `package.json`. Opening Compare runs them once per finished attempt and commit (`web/server/compare-checks.ts`), in the same order for all, one attempt at a time.
  - *Where.* A new sandbox per attempt (`lib/check-sandbox.ts`, kind `check`) with a clone of the attempt's commit and the toolchain: no agent login, no token, no operator environment, no other branch. Its network reaches the package registries, read only. It counts toward the sandbox cap; at the cap the tab says "Waiting for a free sandbox". A command has 10 minutes, an attempt 30.
  - *Result.* Exit code 0 is **Passed**, any other is **Failed**. **Timed out** and **Could not run** (no sandbox, no such command, a restart) carry their reason. A result keeps its commands, commit, time and exit code, and the last 16 KB of output as masked plain text. A changed list marks older results until **Run the checks again**.
  - *Edited tests.* An attempt can change the tests that judge it, so its cell names the test files and check configuration it changed, from git.
  - *Clean-up.* The sandbox's name is stored before it is made and deleted by that name, project and kind when the commands end. After a restart the server deletes what the last one left; a name stays stored until its deletion worked. Results (`<state>/<project>/comparison-checks/<thread id>.json`) go with their comparison.
- **Reviewer.** Opening Compare with at least two finished attempts starts one reviewer session (`web/server/compare-review.ts`). It is an ordinary runner session in its own OpenShell sandbox, with the agent and model of the first finished attempt, and it uses the operator's plan. Without a sandbox there is no reviewer, and the tab says so.
  - *Blind.* It gets the task and the diffs as files `A.diff`, `B.diff` (`C.diff`) in random order, in a commit over the shared start. Agent, maker and model names (with their version, however they are spelled), attempt and branch names and commit trailers are masked (`blindText` in `lib/attempt-review.ts`, `runWords` in `lib/run-names.ts`); commit messages are not included. `task.md` holds the prompt and then the follow-ups in order, each marked as sent to all changes or only to some, by letter (`taskFile`); the reviewer is told not to blame a change for a follow-up it never got. A coding style can still give an agent away.
  - *Answer.* One JSON object: 1 to 5 differences with a text per change, a pick or "none", why, and when to choose another one. `parseReview` checks the shape, the letters and the lengths; anything else shows as **No suggestion** with the reason. The text is untrusted and drawn as plain text.
  - *Life.* The answer is read from the session's last report, so a server restart loses nothing. The session closes once it answered, or after 15 minutes. A change to an attempt's commit marks the review as older and withdraws the suggestion. **Ask the reviewer again** starts a new one. When an attempt that got a follow-up has new commits, a new review starts by itself, once per set of commits, as soon as all have stopped and Compare is open, or when it is opened next; without new commits, or with nobody looking, nothing runs and no usage is spent. The card then says that the results are compared **again**.
- **Steps.** A card's bar marks a step done only from a record: **Build** when the agent finished, **Check** when all checks passed on its commit, **Review** when a reviewer answered about the commit it has now, and **Land** on the kept attempt when the thread's pull request is merged. A step nobody did stays empty, also between two that are done.
- **Try it.** The tab shows while every finished attempt has a [dev server preview](previews.md) that the agent proposed and the operator opened, and that runs or closed only because another one opened. One preview runs at a time: the tab links to that one, and **Switch to this** opens another in its place. A preview that ended for another reason, such as its hour or **Close**, takes the tab with it. Temmo starts no server for it.
- **Keep one.** `op: "keep"` (`web/server/compare-keep.ts`) stores the choice once, makes the kept session the thread's lead, ends a review that still runs, and closes the other attempts through the runner's normal close, which saves their work first. Their branches and saved refs stay, and nothing is merged or pushed. The thread takes over the kept attempt's worktree and branch, so it has a diff and **Create PR** like any other thread; the button also stands under the choice, and pushing waits for its press. Files that no commit holds are not in that branch, so a line counts them and asks to have them committed. When the bus was down at the choice, or the choice is older than this step, reading the comparison sets the branch. A second choice is refused. A close that failed shows its reason and a button to close that session again.
- **Restart.** The file is read again. An attempt that the restart cut before its session existed shows "Temmo restarted…"; if its session's record appears later, the card follows it.
- **Clean-up.** The file goes when its thread is gone, or 30 days after the thread was archived; each new comparison sweeps. Branches and saved work are never removed with it.

## Naming

The agent names its thread. `sync` titles a thread from its lead session (`leadSession`, else its first session; `sessionTitle` and `nextTitle` in `lib/threads.ts`):

| Source | Title |
|---|---|
| the thread's [purpose](#purpose), else its lead's | as stated; later activity lines and prompts leave it alone |
| else the lead's `set_identity` activity line | its first line, whitespace collapsed; updated when it changes |
| else the lead's first prompt (UI-server memory) | its first line that says what to do, clipped to 60 characters, set as soon as the prompt arrives |
| else | the session's name unless it is an address or `agent-<hex>`, else the worktree folder, else `Untitled`; never the session address |

`title_source` records who set the title. `auto` follows the lead; `operator` (a rename, or a create with a title) freezes it. Rows from before the column hold NULL: `sync` retitles one only when its title contains `#` or equals its worktree folder name, then marks it `auto`. A retitle leaves `updated_at` alone, so naming never reorders the sidebar. `sync` returns `retitled` when it renamed any thread, and the bus backfill logs that count.

Every new thread gets a title at once: a UI start from its prompt, a synced or spawned session from `sessionTitle` or the fallback, a pattern run's thread from its session's title (`run <id>` until it has one). A prompt title replaces only a fallback, `run <id>`, or a title cut from that same prompt, so a later prompt never replaces the first.

The UI server's sync posts a known lead again when `nextTitle` says its thread's title would change. A prompt in the activity stream triggers that sync, as a registry change does.

### Purpose

A thread's purpose is one line that says what the work is for. It is the thread's title until the operator renames the thread (`lib/thread-purpose.ts`). The first of these that exists wins (`startPurpose`):

1. What the start stated: `purpose` on `spawn_agent` and `team_start`, `--purpose` on `temmo spawn` and `temmo team start`, `purpose` on the runner's `POST /v1/sessions`. It is optional; whitespace collapses and text past 200 characters is cut, so no caller is refused.
2. The title of the task the start names (`taskId`).
3. The prompt's first line that says what to do, clipped to 60 characters (`promptPurpose`). It skips "You are the independent reviewer", headings that only name a section, bare labels and temmo's own notes. A line "Task <id>…" becomes that task's title when the task list holds the id (`taskThreadTitle`, the same rule the sidebar uses).

What the operator types in the composer is the prompt of rule 3. A pattern or team run's sessions take the run's task. A session that carries on another one's work states none, because its thread has one.

The runner keeps the purpose on its session record, a host start on the registry record (`TEMMO_PURPOSE`, read by the hook), and `sync` copies the lead's to `threads.purpose`. A session started in a terminal has no purpose, so its thread still follows its activity line. `threads.purpose` arrives with `ADD COLUMN IF NOT EXISTS`; an older server ignores it.

### Reuse

The new-session composer looks for an open thread that is already on what the prompt names (`sameWork` in `web/lib/same-work.ts`) and shows one line under the prompt: "**\<title\>** is already on this", with **Continue there** and **Start new**. Only exact links count:

| The prompt holds | The thread matches when |
|---|---|
| a task id of the project's task list | its title starts "Task <id>", one of its sessions owns the task, or the task's review is on its branch |
| a branch name (whole word; never `main`, `master` or one plain word) | it is the thread's branch or the head of one of its PRs |
| `#12`, `PR 12`, `issue 12`, or a GitHub pull or issue link | one of its PRs, its title or its purpose names that number, in the same repository for a link |
| nothing, but **Existing worktree** picks a folder | the thread works in that worktree |

Archived threads and helpers never match; the newest match wins. **Continue there** picks that thread for the start, **Start new** dismisses the line for it. A send while the line is open starts nothing: it moves the focus to **Continue there**, and the choice then sends. Similar words never match, and an issue named only past the first line of a thread's first prompt is not found.

## Sidebar

The thread list has two sections (`sidebarSections` in `web/lib/thread-groups.ts`). **My threads** holds the threads the operator started, grouped Waiting on you, Pinned, Working, Active, Settled, Snoozed and Archived, then sessions outside any thread. **Automation** holds one collapsed row per team, pattern or factory run: every thread with a `pattern_run` joins its run's row. The row shows the pattern name (from the last 20 runs in the snapshot, else the thread title, else the run id), the run's status, and a Waiting on you mark when any member waits; runs that wait sort first. Expanding the row lists the run's member sessions. A run whose threads are all archived leaves Automation unless a member waits. The split moves rows only: the same threads count as waiting.

A thread row's title is the task's own title when the thread starts "Task <id>" and the task list holds that id (`taskThreadTitle` in `lib/thread-purpose.ts`). Under it the row names the lead agent by harness or model and its state, such as "Claude · Working" (`web/app/thread-agent-line.tsx`). The row's `…` menu starts with the raw session address, which replaces the old place line.

Under a thread's sessions come its [helpers](#helpers) that no link above already names: five live ones, then **N finished helpers**. The thread chat's agent strip has a chip per helper, and a helper's strip starts with a chip back to the thread it helps.

The row's `…` menu holds Rename…, Pin or Unpin, Mark active (snoozed or settled threads), Settle, Snooze, and Archive or Unarchive. Archived threads stay in the collapsed Archived group; the UI snapshot lists them with the rest.

The sidebar's Menu holds Archive inactive…: it archives every thread not already archived whose `updated_at` is older than 24 h and whose sessions are all offline, ended, gone, or idle in the runner for as long (`inactiveThreads` in `web/lib/thread-groups.ts`). It skips pinned threads, threads with a failed session and threads with an open question. A confirm shows the count first.

### Unread

The server keeps each signed-in login's last-opened time per thread in `thread-seen.json` under the project's state folder (`lib/thread-seen.ts`; the name `operator` without sign-in), so it survives a restart. The list each viewer gets carries that login's times. The UI posts op `seen` (`POST /api/thread`) when a thread opens, and shows it read at once. A thread is unread when its newest post by another peer, or its sessions' newest run event, is newer than that time (`web/lib/thread-unread.js`). The operator's own newest post raises the read mark, so what was posted before it reads; a newer agent post or run event makes the thread unread again. The newest post is cached for 5 s per thread. A thread with no recorded time counts from its creation. An unread row shows a bold title and a dot labelled Unread; **N unread** at the top of the thread list and beside Home's Recent threads counts them and shows only those threads. The bell counts what waits on you, never unread threads. Archived threads do not count.

### Every project

Each snapshot carries `fleetThreads`, one row per thread of every open project (`web/lib/fleet-threads.ts`): every thread that waits, works or is held, the 99 newest unread ones and the 10 newest others, plus the full unread count. A thread shows once, in the first group that fits: Waiting on you, Unread, Working, AFK hold, Recent. Each group draws 8 rows, then **Show more**. A thread opened in this browser reads at once.

## Archive idle threads

The runner closes quiet threads on a schedule of its own (`quietThreads` in `lib/quiet-threads.ts`). A thread goes when all of these hold for the whole period:

- its `updated_at`, its sessions' newest records and its channel's newest post are older;
- every session is offline, ended, gone, or idle in the runner for the whole period, and none owes or awaits an answer to a question;
- no session failed, or a person opened the thread after it failed;
- no helper of it, in any project, is short of the same rule. A project that cannot be read holds nothing.

Pinned, watched and unread threads stay, and so do those already quiet when closing began ([Closing](#closing)); `temmo thread archive-idle` by hand keeps to the same rules. The sweep is off until `defaults.json` sets `"archiveIdleSweep": true`; `"archiveIdleDays"` (default 7, 0 turns it off) is the period ([Configuration](configuration.md#auto-join-every-repo-defaultsjson)). The row's "Quiet for a week" assumes the default.

`lib/archive-idle-sweep.ts` runs on the runner's durable schedule like the factory and reflect ticks, once a day per project: each project's last sweep — when it ran and exactly which threads it archived, each with the `updated_at` stamp its archive wrote — is recorded in `archive-idle-sweep.json` under the state dir, so a runner restart does not sweep twice and one project's failure does not stop the others. After a sweep that archived something, one line with the count goes to the project channel.

`temmo thread archive-idle` runs the sweep for the current project when it is enabled. `--dry-run` reports what a sweep would archive without writing, recording or posting, even while the sweep is off. `--undo` restores exactly the threads the last recorded sweep archived: a thread whose `updated_at` moved since the archive (someone edited or ran it) is left as it is and named in the report. Undo keeps the sweep's time and empties the recorded list — the project still counts as swept that day, and a further undo says there is nothing to undo. A sweep that archives nothing keeps the earlier list and only moves the time, so the last sweep stays undoable until it is undone.

## Backfill

`node tools/backfill-thread-parents.mjs` puts helper threads opened before the [Helpers](#helpers) rule crossed projects under their parent's thread. It is a dry run that prints counts; `--apply` writes and `--undo` restores.

A top-level thread moves when every session in it was started by an agent: it goes under the thread of the first session's parent. A thread stays when it is pinned, renamed, holds a session a person started, or holds a session whose record is gone. The script sets `parent_thread_id` and nothing else, so no session, title, folder or `updated_at` changes. The previous parents are kept in `thread-backfill.json` under the state dir. `--undo` leaves a thread whose parent changed since, and a second `--apply` moves nothing.

`node tools/backfill-thread-parents.mjs --close` closes the threads that were finished before closing began, by the rules in [Closing](#closing). Run it after the parents, so finished helpers close with the thread they helped. It takes the same flags:

- no flag: per project, how many would close as merged and as quiet, and how many finished ones are held as pinned, watched, waiting or unread. It writes nothing. Projects whose pull requests `gh` cannot read are named; only their quiet threads count.
- `--apply`: closes them through the bus, as one run in the same file. A thread that changed after the count stays. It stops at the first thread when the bus is too old to keep the reason.
- `--undo`: reopens every thread the last run closed; a second `--undo` takes the run before it. A thread that changed since stays as it is. A reopened thread does not close again for the same merge.

A worktree deleted before the first pass leaves no branch to match, so such a thread closes as quiet, not merged.

## Thread channels

A thread is also a channel, like a Discord channel: a post to `thread:<id>` reaches every session listening in the thread. The operator's composer posts there whenever a thread is open; an agent posts with `send` to `thread:<id>`. `lib/thread-channels.ts` resolves the recipients and `lib/thread-listening.ts` holds the rule.

### Who receives a post

A **subagent** is a session with a `parent` in its registry entry or owned record (spawn_agent children, native child sessions). A **cooperative** session has no parent. A **member** has the thread's `thread_sessions` row. The **setting** is the session's `thread_listeners` row for the thread: on, off, or none (the role default).

| Role | Member | Setting | @mentioned | Delivered |
|---|---|---|---|---|
| cooperative | yes | none | no | yes |
| cooperative | yes | none | yes | yes |
| cooperative | yes | off | no | no |
| cooperative | yes | off | yes | yes |
| cooperative | no | none | no | no |
| cooperative | no | none | yes | yes |
| subagent | yes | none | no | no |
| subagent | yes | none | yes | yes |
| subagent | no | none | no | no |
| subagent | no | none | yes | yes |
| any | any | on | any | yes |
| ended session | any | any | any | never |
| the sender | | | | never |

- A mention is `@peer#label`, or `@peer` for a member or a session with a setting row. A non-member is reached by its full address only.
- A recipient must be a session in the project registry. An **ended** session gets no copy and no wake: it is offline and its worktree was deleted (`worktreeGone`), the sessions the sidebar marks "ended". An address the registry no longer has gets nothing either.
- Muted means not delivered: no inbox entry, so nothing wakes the session. It can still read the thread with `thread_messages`.

### Delivery

```mermaid
sequenceDiagram
  participant S as Sender (operator UI or agent)
  participant B as Bus
  participant R as Each recipient's inbox
  S->>B: GET /threads/<id>/channel (members and settings)
  Note over S: thread-listening rule, registry roles, mentions
  S->>B: publish the post on temmo-<project>--th-<hex>, thread_id set
  S->>R: one direct copy per recipient: threadId, channel = post id
  Note over R: the existing inbox, hook, wait and dispatcher paths deliver it
```

The post itself lives once on the thread topic with `events.thread_id` set; nothing reads that topic for delivery. Each copy is an ordinary direct message to `peer#label`, so delivery, wakes and receipts need no new path. A copy carries `threadId` and `channel` in its envelope and leaves `events.thread_id` NULL, so the thread's history holds each post once. An operator copy is an `operatorThread` message, so the agent can answer with `reply_to_operator`. An agent reading a copy sees `thread: <id>` on the message.

A thread post takes no `await_reply` and no `expect_reply`: many sessions get a copy, so no single reply answers it. `send` rejects both on a `thread:<id>` target.

In the UI the composer of an open thread reads "Everyone listening in <thread title>". A post there goes to the channel; `@name` still sends one direct copy to that agent, and a bare `@peer` reaches that peer's running sessions as a project-chat mention does. A post that tags a task (`#task`) keeps going to the task's owner. The UI wakes every recipient the way it wakes the target of a direct message: an offline session resumes, a running one reads the copy at its next turn. An agent's post wakes recipients as an agent's direct message does: the dispatcher pushes it to running sessions.

A session's chat is a direct chat, also for a thread member: opening an agent from the sidebar, the agent strip or a sender's name never opens the thread. It shows only the direct messages between the operator and that session, never a thread post or the copy a listening session got of one, and its composer reads "Direct to <agent>" and sends no `thread` id. Such a message stays off the thread topic and carries no `events.thread_id`, so no other session can read it with `thread_messages`. The thread chat is where the thread's posts, and the agents' direct answers to the operator, show together.

### Thread view

A thread row in the sidebar opens the thread chat (`#project=<p>&level=thread&thread=<id>`). The header names the thread with its place beneath. Under the header, the agent strip (`web/app/thread-agents.tsx`) shows one chip per session the thread lists that still has a card, lead first, at every width: a dot for live, `lead` on the lead, ended sessions greyed. A chip opens that agent's own chat. A sender's name or avatar on a post opens its chat too, and on a phone the up/down switcher does the same. In a session the header's title is the agent's name, with the project and the thread's name beneath, the name a link back to the thread chat; a wide header adds the place and the model. The feed shows the thread topic's posts, oldest first, from `/api/events?thread=<id>`; the UI server keeps that topic subscribed while the view is open, so new posts arrive live. Its composer posts to the channel.

Tapping a session whose thread has a branch and worktree opens its chat with the **Diff** panel: a column beside the chat, or a sheet over it on a phone. A link that names no panel tab opens Diff on a wide screen once the thread list loads. On a phone it opens the chat alone, because the list can arrive while the operator is typing; **Open panel** in the header's **…** menu opens the sheet. A session tapped before the list has loaded opens its sheet when the list arrives, unless the operator has touched the page or typed since.

**Add agent** (the person-plus button in the thread chat's and a thread session's header; in a session's **…** menu at every width, and in a thread chat's on a phone) opens the new-session composer with that thread picked. The composer reads `Start in <project> → <thread>`; its picker lists **New thread** (the default) and the project's threads that aren't archived. A start in a thread sends `thread` and no place or code mode, and the server runs the agent in the thread's worktree and adds it to the thread.

**Chat** in the sidebar's project menu opens the project chat. On a phone, **Project chat** tops the project's Threads page.

Closing the new-session composer (its X or Escape) returns to the chat it was opened from: the thread chat, a session chat, or the project chat.

In the sidebar a session is a row in its own thread only, the one `thread_sessions` names. A child that works in another thread shows under its parent as an underlined link, `↗ <name> in thread <title>`, which opens the child in its own thread; the link says only whether the child works, and the parent's thread leaves the child out of its "N working" count. A child no thread lists yet nests under its parent.

A subagent run row under a session in the sidebar opens the run's transcript as the main chat ([Subagents](phone-ui.md#subagents)).

The send endpoint keeps one rule for a `channel` post with a session as `target`: that session gets the post once even when it muted the thread, member or not (a member's subagent in the thread tree included). The UI does not use it, since a session's chat is direct.

### Listening toggle

- MCP `thread_listen {thread, on}` and CLI `temmo thread listen <id> on|off` set the caller's own setting.
- The sidebar's session rows and child links under a thread carry a bell button (bell: listening, bell-off: muted) that sets that session's setting.
- MCP `thread_messages {thread, since?, limit?}` and CLI `temmo thread messages <id> [--since ISO|ID] [--limit N]` read the thread's posts, oldest first: with `since`, the first `limit` posts after that message id or from that time; without it, the newest `limit`. `limit` defaults to 30, maximum 100. `more` is true when posts remain past the page. It returns the rows with `events.thread_id`: channel posts, and operator messages sent from the thread view that a `#task` tag routed to one owner. An operator's direct message to a session, sent from that session's chat, carries no thread id and is never returned.

### Storage

One additive table, created by `migrateThreadChannels` (`lib/thread-channel-store.ts`) under the same schema advisory lock:

```sql
CREATE TABLE IF NOT EXISTS thread_listeners (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  session TEXT NOT NULL,        -- address peer#label
  listening BOOLEAN NOT NULL,
  updated_at BIGINT NOT NULL,   -- ms
  PRIMARY KEY (thread_id, session)
)
```

No row means the role default. A table instead of a column on `thread_sessions`: that table's key `(project, session)` gives a session one thread, so a non-member who opts in to another thread has no row there. A non-member who turns listening on gets a `thread_listeners` row with `listening = true` and stays a non-member. A member who moves to another thread keeps its old row, which then counts as a non-member setting for the old thread. Deleting a thread deletes its rows. To reverse: `DROP TABLE bus.thread_listeners`.

| Route | Effect |
|---|---|
| `GET /threads/<id>/channel` | `{thread: {id, project, title, leadSession}, sessions: [{session, member, listening}]}`; `listening` is true, false or null |
| `PUT /threads/<id>/listening` | `{session, on}`: `on` true or false stores the setting; null deletes it |
| `GET /threads/<id>/messages?since=&limit=` | `{events, more}`: raw events with `thread_id` set |
| `GET /threads/listeners?project=P` | `{listeners: [{thread, session, listening}]}` for every thread of P |

The UI server's `POST /api/thread` takes `op: "listen"` with `{thread, session, on}`. The snapshot's threads carry `listeners`, the stored settings, and the sidebar applies the rule.

## Bus routes

All JSON, behind the bus token.

| Route | Effect |
|---|---|
| `GET /threads?project=P[&archived=1]` | threads of P with sessions and PRs, pinned first, newest update first |
| `GET /threads/<id>` | one thread |
| `POST /threads` | create `{project, title, worktree, branch, baseRef, parentThreadId, leadSession}` |
| `PATCH /threads/<id>` | `{title?, status?, pinned?, leadSession?, closedReason?, worktree?, branch?}`; `worktree` and `branch` are set when an attempt is [kept](#compare-attempts); `closedReason` (`merged` or `quiet`) goes with `status: "archived"` |
| `POST /threads/<id>/prs` | attach `{number?, url?, head, base, state, position?, found?}`; without position it goes on top; `found: true` updates the row with that number instead of adding a second, and leaves `updated_at` |
| `DELETE /threads/<id>/prs/<prId>` | detach; positions above it close the gap |
| `POST /threads/<id>/sessions` | move `{session}` into the thread |
| `POST /threads/sync` | `{project, root, sessions}`: assign unassigned sessions and retitle auto-named threads; returns `{assigned, created, retitled?}` |

The UI server's `POST /api/thread` takes `{project, op, ...}` with `op` one of `list`, `get`, `create`, `rename`, `status`, `pin`, `archive`, `attach-pr`, `detach-pr`, `move-session`, `listen`, and `messages`, and forwards to the bus. `messages` takes `{thread, since?, limit?}` and answers `{thread, title, messages, more}`: the thread's channel posts as chat message rows, oldest first, from the bus page (`GET /threads/<id>/messages`). `archive` takes `{threads: [id, …]}` (1–500) and sets each to `archived`. The UI snapshot carries `threads` for the current project, archived ones included, each with its `place`.

## Migration

On the next bus restart:

1. `CREATE TABLE IF NOT EXISTS` for `threads`, `thread_sessions`, `thread_prs`, and `ALTER TABLE events ADD COLUMN IF NOT EXISTS thread_id`. Existing rows keep `thread_id` NULL.
2. The backfill reads every registered project's registry and owned records and inserts threads and memberships. It deletes nothing and edits no session file.

To reverse it, stop the bus and run `DROP TABLE bus.thread_prs, bus.thread_sessions, bus.threads; ALTER TABLE bus.events DROP COLUMN thread_id;`. Events and files are untouched by both directions.

`purpose` and `closed_reason` arrive the same way: nullable columns an older server neither reads nor writes, so it keeps working beside the new one.

`title_source` arrives with `ALTER TABLE threads ADD COLUMN IF NOT EXISTS title_source` under the same lock; existing rows keep NULL. To reverse it: `ALTER TABLE bus.threads DROP COLUMN title_source;`.
