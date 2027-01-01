# Phone UI

The operator UI is a Next.js (App Router) app in `web/`. [`setup`](quick-start.md) builds it and runs it as the `temmo-ui` systemd user service on `http://127.0.0.1:8795`. To run it by hand, see [Install](install.md#the-ui-by-hand).

The server serves every project in `~/.config/temmo/projects.json`, each resolved from its own `root` with its own URL, token file, and peers, plus every auto-joined repo (see [Configuration](configuration.md#auto-join-every-repo-defaultsjson)). It keeps the bus token and raw harness session IDs server-side. The browser sees only public `peer#label` identities.

## Starting

The page draws nothing of its own until its first scripts have loaded, so `web/app/starting.tsx` shows "Loading Temmo…" from the server's HTML. When a script fails, the page fetches the scripts again past the browser's cache, trying for 15 seconds because a deploy restarts the server, and reloads once per tab. If that fails, it shows "Temmo didn’t load" with a Reload button. The same screen stays until `/api/auth/me` answers. A start still going after 15 seconds shows the button without reloading.

The page asks who is signed in and opens the stream of the screen in its address before the console's script is there (`web/app/early.ts`). The chat, the task board, Settings and every other part that Home does not show are scripts of their own (`web/app/screen-loads.ts`): the one the address names comes at the start, the rest one at a time while the page is quiet. A part that fails to load says so in its place, with a Reload button.

## UI settings

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_UI_WORKSPACE` | current directory | Fallback project directory, used only when `projects.json` lists no usable project |
| `TEMMO_UI_PORT` | `8795` | Loopback port for `npm run ui` |
| `TEMMO_UI_ORIGIN` | — | HTTPS origin allowed to post, e.g. `https://temmo-ui.<tailnet>.ts.net` (no trailing slash) |

The UI has no login unless you add [GitHub sign-in](github-sign-in.md). Access control is the loopback bind plus Tailscale. Every `POST /api/*` must come from the UI's own origin (`TEMMO_UI_ORIGIN`, or `http://127.0.0.1:<port>` locally), which blocks cross-site request forgery. Pages carry a per-request script nonce in their Content Security Policy.

## Run as a service

`setup` writes `~/.config/systemd/user/temmo-ui.service` (description "Temmo UI") that runs `next start web -H 127.0.0.1 -p 8795` from the checkout with `NODE_ENV=production`, `Restart=on-failure`, and `UMask=0077`. It keeps an existing unit. A hand-written unit looks like this:

```ini
[Unit]
Description=Temmo messaging UI

[Service]
WorkingDirectory=%h/ai-collab
Environment=NODE_ENV=production
Environment=TEMMO_UI_WORKSPACE=%h/my-project
Environment=TEMMO_UI_ORIGIN=https://temmo-ui.<tailnet>.ts.net
ExecStart=/usr/bin/node %h/ai-collab/node_modules/next/dist/bin/next start %h/ai-collab/web -H 127.0.0.1 -p 8795
Restart=on-failure
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
```

Run `npm ci && npm run build` in the checkout before `systemctl --user restart temmo-ui`. Each successful build publishes a fresh directory under `web/.next-builds/`. The running service keeps using its original directory until restart, which is why a build is never pruned while a server may be serving it: after publishing, the build script keeps `current`, every build a live `next start` process started from this checkout could be serving (the newest one that existed when that process started), and the three newest builds. It removes the rest and prints what it reclaimed; `npm run build:prune` does the same on its own. `next build` records the absolute path of `web/server/ui.ts`; rebuild after moving the checkout.

## Live updates

The browser reads one AG-UI SSE stream from `/api/events` using `@ag-ui/client`. A `STATE_SNAPSHOT` refreshes the chat and session view. In an Activity view (`view=activity`), the same stream replays activity events and then sends new ones as they arrive. Tasks and Pull requests read `view=board`. It and every other view list pattern runs without their handoff log and definition, patterns without their team.dot text and handoffs, and no team templates; only Teams, on the plain project stream, carries them. Every view lists all of the project's runs, patterns, threads, sessions and tasks, because the page computes its counts from them.

The page asks for `rows=1`. It then gets the full `STATE_SNAPSHOT` once per connection, and after that `temmo.state-changes` events that hold only the changed fields and, for lists whose rows have ids, only the changed rows and the keys of removed ones (`web/lib/state-changes.js`). A change that these cannot express, such as `tasks` turning from null into an object, carries the full state. Each event carries a frame number, and every 25 s a `temmo.state-frame` event names the newest one. A page that finds a gap reconnects and starts from a full state, so a lost event leaves a stale row for at most 25 s plus the 0.5 s reconnect delay. A page without `rows=1`, such as one opened before a deploy, gets a full `STATE_SNAPSHOT` on every change.

The card renderer (`web/components/a2ui/surface-renderer.jsx`) is a separate script, fetched once the first state has arrived. See the [AG-UI event protocol](ag-ui.md). The server holds a single bus streaming subscription (`/<topic1>,<topic2>/json`) shared by all browsers and by every project on the same bus. It fetches stored events (`poll=1&since=all`) when it loads a project and reconnects from the last observed timestamp with a one-second overlap. The activity topic's history keeps the newest 3 MB of stored events, and the hub keeps 500 events per topic.

On a phone, drag the list down from its top, or up from its bottom, past 70 px to refresh: the app reconnects its stream like **Retry**, and a failure turns the light below red. The gesture uses touch events only and is ignored while text is selected or the focused composer holds a draft; the page keeps `overscroll-none`, so the browser's own reload never fires.

A small light at the top edge shows the connection (`web/lib/connection.ts`, `web/app/connection-light.tsx`). It lies over the page, so nothing moves, and the last content stays readable. The page retries a drop after 0.5 s and then every 3 s.

| Light | When |
| --- | --- |
| None | The connection works, or it has been away for less than 1.2 s |
| Yellow, pulsing | The page reconnects by itself |
| Red, longer | 30 s without a connection, a failed **Retry**, or a refusal that Temmo did not word, such as a proxy's 404. The page keeps retrying, except after such a refusal |
| Green, 1.5 s | The connection is back after yellow or red |

Tap the light to read what happens, since when and how old the page is, and to retry. A page error, such as an unknown project or a signed-out account, keeps its box in the page (`web/lib/stream-link.ts` separates the two). A screen with nothing saved shows its loading line while the first answer is out, and after 5 s adds that it is taking longer than usual. It says in the page that there is no connection only once an attempt failed or the light is red.

After a deploy, an open page shows an "Update available" toast when it reconnects; tap Reload to load the new build. The page compares its build id with `GET /api/version`.

**Switching screens is instant.** The console keeps the last view it saw of each of the newest six `/api/events` streams — the state snapshot, the activity rows and the A2UI surfaces (`web/lib/stream-views.js`) — and remembers them for as long as the tab is open. Switching back to a project, a session timeline, Subagents, Raw activity or Home renders that view at once, then the reconnected stream replaces it with the current state; the newest state always wins. Reading a view makes it the most recent, so a screen the operator keeps returning to is never the one dropped. A screen that was never loaded still waits for its first state frame, with the previous project list beside it so the sidebar never empties.

A project, session or thread chat opens at its newest message and follows it. It draws the newest 20 rows first and adds the older ones above them 20 at a time while the page is quiet, without moving what the reader looks at (`web/app/older-messages.ts`). A quote's link to a message not drawn yet goes there once it is; a search result draws every row at once. Every other view opens at its top the first time and never scrolls by itself; after that it returns to where this tab last left it, on Back and after a reload. Tasks also keeps its view and status filter. The browser's `sessionStorage` holds these places (`web/lib/view-memory.js`, `web/lib/keep-scroll.js`), and signing out removes them.

## Home

**Thread chat** (`#project=<p>&level=thread&thread=<id>`, a sidebar thread row) shows the thread's channel posts, oldest first, and posts to its listeners; see [Threads](threads.md#thread-view). Its header's Add agent button starts an agent inside the thread; the new-session composer's `Start in <project> →` picker chooses New thread or an existing thread. When an open thread is already on the task, branch, PR or issue the prompt names, one line under the prompt says so, with **Continue there** and **Start new**; see [Reuse](threads.md#reuse). The sidebar's Project chat row opens the project chat. The strip under the header also leads to the thread's [helpers](threads.md#helpers), and from a helper back to the thread it helps; the thread list shows helpers inside their thread, not beside it.

**Home** (`#home`, the landing page, the header's house button, or the sidebar logo) shows one card per session across every project: avatar, the thread or task title when it has one, else the name the harness set, with the `harness#label` address and the session's model beside it, project, state, last action (tool and summary), last active, "started by …", and running subagents nested under the card. A child session whose registry `parent` is listed nests under its parent. Cards group by state; Offline starts collapsed.

With no project, Home and the Projects page show **No project yet** (`web/app/first-project.tsx`): start an agent in a git repo from a terminal, with the command of the first installed agent to copy. Home also offers [Open a repo](configuration.md).

### Session states

Every screen takes a session's state from one rule, `sessionState` in `web/lib/session-state.js`. The first row that matches wins:

| State | Rule | Dot |
|---|---|---|
| Failed | offline with a reason from the runner | hollow ring |
| Waiting on you | the operator owes it an answer: an open approval, choice, question or run request of its own, blocking or not, or an unanswered task question it asked or whose task it owns; or its agent [is not logged in](#when-an-agent-is-not-logged-in) | primary |
| AFK hold | online, AFK mode not `off`, the latest row is `turn ended`, and the latest status is `hold`, which the Stop hook publishes only when it waits for the operator (after `wait_for_operator` or an important question). A `start` status ends it when the hold continues with a message or an answer, or at the session's next prompt (Cursor `beforeSubmitPrompt` included), tool call other than the temmo `wait_for_answer` and `wait_for_operator`, subagent start or compaction. A running job outranks a hold | foreground |
| Working | the runner says the turn runs, however long it is silent; or a running job, an open tool call under 15 minutes old, a running subagent, or any activity in the last 60 seconds | live |
| Idle | online, and none of the above | foreground |
| Offline | everything else | muted |

A turn silent for `TEMMO_STALL_MS` (default 30 minutes) stops reading Working: the runner's watchdog records a reason, so the session reads Failed with "no harness activity for 30 minutes".

A project row counts its sessions as running, failed, idle and on hold; offline sessions stay out of the summary, and a project with only offline sessions reads "Nothing running" (`projectSummary` in `web/lib/project-rows.js`). The row names the project's folder, or its id without the generated hash; two rows that would read alike add the first six hash digits, or the whole id (`projectNames`). Counts come from `projectCounts` and `projectQuiet` in the snapshot. A session held up by the operator shows in the row's "N waiting on you".

A waiting session whose turn goes on also says **still working**, and counts as working. Every dot carries its state's name for a screen reader. Names, chips, dots and text colors come from `STATE_LABELS`, `STATE_CHIP`, `STATE_DOT` and `STATE_TEXT`.

Home shows a failure active in the last 24 hours in its own Failed group, with the runner's reason. Older failures go to the inactive fold, whose label counts them: "Show 353 inactive · 2 failed". A failed session with an open question stays Failed; the question stays in Decisions, and the card says an answer may not wake the agent.

An offline card last active a day ago or more (or whose nested sessions were) is **Dead**: kept, but behind one tap.

Approvals, choices and questions are answered on the card.

**What changed since you last looked.** A **Since \<time\>** card stands above the agent list: merged builds, reviews ready to land and failed sessions since the operator's last **Mark seen**, newest first, at most six rows, then "N more", which opens [Recent progress](#project-views). No changes: the card is absent, not empty. A first visit starts at now and shows no card. The rows come from stored data only — accepted builds whose commit is on origin/main, merged pull requests named by the checkout's own origin/main log (the deploy timer's fetch, so still no GitHub call), the review batch's ready reviews, and sessions the registry holds offline with a reason — so Home's stream makes no model call and no GitHub call. Each row is named by its thread or task title, falling back to the `harness#label` address, which stays in the row's menu. Merged and PR-ready rows open the task; a merged row from the log with a github.com remote opens its pull request in a new tab, and a row without one has no link. A failed row opens its thread, else the session, and is dated by when the runner marked it, so a restart does not make it new. The card never rows a waiting session: it only says what Temmo already knows. Times read `14:01` for today, name the day once it is not today (`Mon 14:01`), and show the date beyond six days (`web/lib/since-time.js`). **Mark seen** posts the `home-seen` action, storing the operator's time in `home-seen.json` in the state dir beside the thread read state; only it moves the time, a mark never goes back, and the times stay per operator. Server: `web/server/since.ts`, `web/server/merged-prs.ts` and `lib/home-seen.ts`; browser: `web/app/since-card.jsx` and `web/lib/since-time.js`.

Home reads from the top: **Waiting on you** with its count and a link to Decisions for what no card below shows (on a phone one line that opens Decisions), **Failed**, **Working**, **AFK hold**, **Recent threads** (five, unread first, with the unread count), the idle sessions, then **Pull requests · N open**, one line that opens the PRs tab. A pull request keeps its card on Home only when it can land now: its gate allows the merge, or it is approved with green checks and no Merge question about it waits in Decisions.

The browser opens `/api/events?view=home`; the server adds a `sessions` list to the pushed state and opens each project's status, broadcast and activity topics once on the shared hubs, so Home adds no polling. A project whose topics fail is listed as unavailable. When Home or Sessions holds more than 40 cards, the first state frame carries the live, waiting, failed and just-active cards and `sessionsPending`, or the 40 most recent cards when none of those exist, and the next frame carries the rest, so the list paints before the full registry arrives. A screen that already shows the full list keeps those cards until the next full frame arrives.

A runner-owned permission card also shows **Mode: <current> ▾** beside Allow and Deny (under the card when the A2UI surface draws the buttons). The menu lists the runner's permission modes for that harness, keeps `full-access` only for a session in OpenShell, and sends `/mode <mode>` through the `command` action; the card stays open for the pending request whether or not the change succeeds, and the notice line shows the runner's answer. **Allow and switch to auto** appears when the harness offers `auto`: it sends `/mode auto` and allows the request once the runner confirms. Server: `withModeControl` in `web/server/ui.ts` adds `modeControl` to open owned approvals; browser: `web/app/mode-menu.tsx`, `web/lib/approval-mode.js`.

A session whose card is dead is folded into a **Dead** section below Offline, closed by default; tapping its header shows the cards, and the choice is remembered per view like Offline. Only an offline session becomes dead, so a running one never hides.

**Sessions whose worktree is gone are dropped.** When a session was started in a worktree under the project root (`<root>/.claude/worktrees/<name>`, or any `…/worktrees/<name>` path) and that folder no longer exists, an offline session's card is left out of Home, Sessions, the sidebar counts and the waiting count. Its registry entry is kept, so the session's activity, direct chat and `dispose` still work; only the card is hidden. A running session, a sandbox and a plain folder are never judged by this rule (`worktreeGone` in `lib/sessions/registry.ts`).

## Levels

From 768 px up, the sidebar lists the projects. Its Decisions button, under the project switcher, opens the Decisions page with the waiting count beside it. With a project picked, that project's menu comes next: **Chat** (the project chat), **Tasks** and **PRs**. The thread list below it takes the place of **Threads**. The sidebar's footer **Settings** button opens the Settings page.

Below 768 px there is no sidebar. A bottom bar sits under every screen, with the same four buttons in the same places: **Home**, **Decisions** (with its count on every screen, Home included, where the Waiting on you line shows the same number), **Projects** and **Settings**, which opens the Settings page directly (`web/app/phone-nav.tsx`).

A project's menu stands right above the bar on every screen of that project, chats included: **Factory**, **Threads**, **Tasks** (with the number not done) and **PRs** (`web/app/project-tabs.tsx`). The phone shows all four; the sidebar keeps its own menu without Factory. The items keep their order and place on the phone and in the sidebar; only the mark moves. A chat marks **Threads**, which lists every chat; Teams, All sessions and History mark none. Outside a project there is no project menu.

A chat shows one more line above the project's menu while another thread is live, and the sidebar shows it under the menu on every page of a project (`web/app/live-line.tsx`). Its left side counts the live threads of every project ("3 waiting · 5 working") and opens them as a list, a sheet on a phone: one tap opens the list, one more the thread. The threads that waited longest come first, and the open one reads **Open now**. **Next waiting** names the thread it opens. It goes round every waiting thread before it returns to one. The line counts threads; the Decisions badge counts questions. The menu and the bar keep their place with and without the line.

Home and a project's pages also have a row of projects on top (`web/app/project-row.tsx`): **All**, the projects waiting on you, then up to four you opened last, and **More**. One tap switches project and keeps the open page; from Home it opens Threads. The order is set when Home opens and holds until Home opens again. With one project there is no row. A chat leaves this row out. The line, the menu and the bar are 44 px high each.

A chat showing its last message keeps showing it as the keyboard opens and closes. These rows step aside while a text box has focus and the on-screen keyboard is open, and return when the keyboard closes, even with the box still focused. The keyboard counts as open when the visible height is more than 120 px under the tallest seen at that width (`useKeyboard` in `web/app/phone-nav.tsx`).

**Projects** and **More** open the Projects page (`#level=projects`, `web/app/projects-page.tsx`): a search, then the projects waiting on you, those opened recently and the others by name. The recently opened list is kept in the browser and cleared at sign-out (`web/lib/recent-projects.js`).

**Factory** (`#project=<p>&level=factory`, `web/app/factory-page.tsx`) is the project's first page on a phone. The header shows the state (**Factory is off**, **Factory has not been started** until the switch is ever set, **Working on N tasks** or **Factory is on**), **Start** (sets running) or **Pause** (sets draining), and an icon button named "Factory settings for <p>" that opens the sheet from `web/app/factory-control.tsx`. Sections: **Needs you** (merge questions the merge sweep or land asked, answered with the Decisions question card and its answer action, plus **See the changes** to the task), **Working now** (building or review tasks whose owner is live or runs jobs; the split is `web/lib/factory-groups.js` over `agendaGroup` in `web/lib/task-board.js`, the Tasks page's grouping; each row names its owner as the thread line does and reads **updated N ago** from `web/lib/age.js`), **Failed in the last day** (stopped tasks whose step failed in the last 24 hours, at most three, as cards), **Up next** (ready tasks in priority order, three), **Landed today** (merge lines and merged PRs since local midnight, each piece of work once), **Stopped** (every other building, review or blocked task: the count, the three updated last as one-line rows with the reason and `stoppedNote`, and **See all** to the project's Tasks page) and **Last 7 days** (their count; merged PRs come from one `gh` list per project, kept 5 minutes, without Dependabot's, `web/server/factory-merges.ts`). Data: `GET /api/factory-home?project=<p>` (`web/server/factory-home-api.ts`, `lib/factory-home.ts`) and `GET /api/factory-status` for the state. The page reloads when the project's tasks or sessions change; a failed reload keeps the content on screen and says so. Plain sentences replace the server's text: hosted mode (403) "The factory is not available on a hosted server."; an unknown project (404) "This project is not set up on this machine."; a failed request "Could not load the factory. Check the connection and try again." with **Try again**. Not shown: the mock's diff sizes and checks on a merge question, the waited-on count (the task store does not record it), and the mock's **Try again** and **Put back in the list** on stopped tasks (Tasks has no action that does either).

A card's bar marks the step the task is at (`lib/factory-step.ts`); the furthest step any signal supports wins, and a failure replaces the activity text with its reason ("checks failed: test").

| Step | Signals |
|---|---|
| **Build** | Status building and nothing below. An unknown PR state stays here. |
| **Check** | The PR's checks run or failed, the merge sweep's last note is a bounce that nobody has written past, or the review packet's own check failed. |
| **Review** | Status review, a live reviewer in the task's run, or green checks. |
| **Land** | An approved PR while the factory's tick runs the merge sweep, an open merge question or its **Merge** answer, or a refused merge. |

The PR's state is the last PR list the server read (`web/server/factory-steps.ts`). `GET /api/factory-home` answers from it at once. When it is 60 seconds old and a building or review task has a linked PR, the same request starts one read of the project's PRs behind the answer and says `refreshing`: at most one a minute per project, and one every 5 minutes after two failures in a row. The visible page reads again every minute, and every 3 seconds while `refreshing`. A failed read keeps the last list while the page stays open; a page never opens on a list older than 5 minutes. Without a list, the task's status, the sweep's notes and the run files decide. A bounce or refused merge whose PR a newer, complete list no longer holds is not shown; while the PR's state is unknown the failure stays with its age.

The task's `now` ([Tasks](tasks.md#now)) is read first (`lib/factory-now.ts`): a verify or merge that runs sets the step and the words, then a failure, then the agent's line. A line shows only while its writer still works on the task; when the server cannot tell, the card says when it was **said**.

At `#level=factory` a desktop browser shows the same page in the main pane; the desktop sidebar lists no Factory entry; the factory word in the header and on a project's row opens it.

On a phone, a project's Threads (`#project=<p>&level=threads`), Tasks and PRs pages name the page above the project in their header. Tasks shows its views (Agenda, Board, Graph, Shipped) as one button. Threads start with their sessions closed. Home's **All threads** opens the threads of every project (`#level=threads`), and its unread button opens the same page with only the unread ones. A wide screen that gets one of these addresses opens the project chat or Home.

A phone chat's header holds a back arrow with the count of things waiting on you, a title, the project's name as a button that opens the Projects page (Back returns to the chat), one short subtitle and one **…** menu. In a session's chat the subtitle is the model and where it runs, `Opus 5.6 · this machine` or `sandbox`; a long project name shortens before either does. Tapping it opens **Session details** (`web/app/session-facts.tsx`), at every width: the model's full id, the machine or the sandbox's name, the folder, the branch, the whole task, and links to the thread and the parent. A fact temmo does not know has no row; no harness reports its effort, so it shows only where the model's id holds it. The menu starts with what the wide header shows as buttons (**New thread**, a button of its own in the project chat; **Add agent to this thread**; **Open panel**), then **Threads**, **Tasks** and **PRs** in the menu's order, **Decisions** with its count and **Settings**, then the session's own actions, **Context** first.

On a wide screen a session's header fits its own column, which the panel narrows. As it narrows, the reason beside **Away** goes first, then the running count, then the model picker, then the state, the thread's place, **Add agent**, **Context** and the word on the **Away** control, which keeps its icon in any state but Off and goes to the menu when Off; in the narrowest column the **Away** icon and the panel button go too, and the menu button carries the muted dot. The title stays, and so does **Stop** while a turn runs. The project chat's header does the same beside its Tasks panel, with **Clear chat** in the menu. A session's **…** menu always has **Away**, **Add agent to this thread**, **Open panel** (or **Close panel**) and **Context**.

The arrow and the phone's back gesture take the same step (`web/lib/phone-history.js`): the previous screen, and Home when a link or a notification opened the chat. A panel is a step over its chat, so the first Back closes the sheet and the second leaves the chat.

Inside a project, pick a level:

| Level | Tabs | Composer sends to |
|---|---|---|
| Project | **Chat**: the broadcast topic, agent questions and approvals, a completion row per finished session turn, and a live row per busy session. | `all` |
| Sessions | A session selector. With no session picked, the project's session cards. A picked session has **Timeline** and **Subagents**; its ⋯ menu opens **Raw activity**. | The session directly; wakes it if offline. No composer on the session list. |

The hash records the view: `level=session&session=<addr>&tab=activity|subagents|raw`. `tab=activity` is the timeline and the default; old `tab=chat` links open it too.

Tapping a message's sender name (or its avatar in the project and thread chats), or an `@peer#session` tag, opens that session's timeline; an `@harness` tag opens the session list. Tapping a completion or live row opens its session. The operator's own messages stay plain.

**Session names** appear next to `harness#label` in the mention picker, the sidebar and the cards. Claude Code: the `session_title` field of its SessionStart and UserPromptSubmit hook input (in the Claude 2.1.330 hook schema). Codex: the thread's newest `thread_name` in `$CODEX_HOME/session_index.jsonl`. OpenCode: the session `title` from `ctx.session.get`, read when the plugin first sees the session. Hooks record it in the local registry at SessionStart, UserPromptSubmit and Stop (`lib/sessions/registry.ts`). Cursor gives none; the UI falls back to the folder name and the first six words of the session's earliest prompt still in the activity history.

A session that holds a live role shows that team and role on the card, in the sidebar, and on its row in the project chat (`product · pm`). The label comes from a running pattern: the session address on that role. A session with no live role shows neither.

A Home session card shows files changed and lines added or removed against the session's base, including untracked files, plus the turn count and the last turn's tokens, when those values are known. The snapshot reads cached totals; git runs on a refresh outside the snapshot. Unknown values stay off the card. A failed tool row shows **Failed**, the tool name, and a short outcome while collapsed; one tap shows the full error.

Each session card shows **where it runs** after its address: `folder` (the project root), `worktree <name>` (under `<root>/.claude/worktrees/` or any other `worktrees/<name>` path), `openshell` (a registry entry with the `sandbox` marker, which the runner writes for a session it started in OpenShell), else the cwd with `~` for home (`sessionPlace` in `lib/sessions/registry.ts`). A **⋯** menu on each card has **Dispose**, enabled for an offline session that has a registry file or an owned record. It posts `/api/dispose` (`web/server/dispose.ts`), which ends a session the runner owns through the same close as **End**, waits for the runner's last registry write, then deletes `<stateDir>/<project>/registry/<address>.json`. A session whose sandbox still exists asks first ("End and remove" or "Cancel"): its saved and uncommitted work comes back to the PC, and files git ignores go with the sandbox folder. The session stays listed, with the reason, when it is running, the runner does not answer, the close has not finished, or some work did not come back. `<stateDir>/<project>/disposed.json` records when each session was disposed (newest 2,000), so old messages in bus history do not list it again; a newer message does.

A **Go to agent** button sits on every Home card, its "started by" parent, each subagent run (in threads, the overview and on cards), and each overview row's agent. In chat, tap the agent's name to open its session. A session started by another shows **Back to parent** under its title, and on a phone in **Session details**; a subagent run's view has **Back to parent** to its session's thread.

## Chat and activity views

A session's **Timeline** interleaves its direct thread and broadcast posts with its activity rows by time: each finished turn folds into one **Working on … · N steps** row, and its final reply shows as a bubble. Live tool calls show while a turn runs. The composer sits below. The project chat shows the broadcast topic, with a **finished** row per completed session turn (its first line of the final reply), a **failed** row per turn that failed for want of a login (its error's first line) and a **working on** row per busy session; tool calls stay out of it. **Raw activity** (the session's ⋯ menu) lists every tool call unfolded.

Rows render by type: prompts as user bubbles, assistant text as Markdown, tool calls as an icon, the tool name, and a one-line summary (tap to see the input), results as a collapsed preview (tap to expand; **Full output** opens the attachment), and errors in red. A prompt typed in the agent's own terminal says so; one the runner gave the session, such as the message that started it from the app, reads as yours and as read. Chat leaves out the notes temmo appends to a prompt for the agent alone: its address, the sandbox's git rules and the lesson list (`withoutAgentNotes` in `lib/machine-prompt.ts`). **Raw activity** keeps them. A call and its result share a row when the harness supplies a call ID. A `compact` row marks a context compaction. **Working…** shows while an agent's latest event is a tool call without a result (for at most 15 minutes). The view follows the newest row like the chat and keeps the last 500 rows.

Use **Attach image** in the chat composer to preview and send a PNG, JPEG, GIF, or WebP image up to 15 MB, with an optional caption. Chat displays images inline in both directions. Tap a filename to open the full image. Use a text message to start a new agent or team with a tag.

`/api/file/<name>` serves a `text/plain` file only when a stored activity event carries it as its attachment; chat topics still serve images only. The newest 500 events per topic are checked in memory; older ones are read by a worker thread (`web/server/history-worker.ts`), which also answers `/api/history`, so a long lookup holds up no other request. Each file is downloaded into a local cache once and then read from disk, so reloads and extra devices cost no refetch ([one download per attachment](messaging.md#one-download-per-attachment)).

### What came of an action

A setting, a task's status, a thread's title, status, pin and bell, and the away mode change on screen when pressed, with **Saving…** until the server answers; a refusal takes the change back and shows the reason (`web/app/use-expected.ts`). A permission mode is the exception: the card says **Changing to …** and keeps naming the mode in force until the runner's own record names the new one.

A done action shows a grey line above the composer for 6 seconds. A failed or refused one shows a red box there that names what failed, why, and what to do next, and a screen reader announces it. The box stays, across screens too, until **Dismiss**, **Retry**, or a newer try of the same action; read from another screen, it names the project and session it came from. **Retry** shows only where the same request can still work: a lost connection, a server error, or a `failed` result. A message, a command, an answer, an ending, a builder start and a review landing start again from their own control instead, because the first try may have gone through. A failed stop is tied to its turn: its box leaves when that turn ends (`turnEndAt` in the snapshot, the session's newest stop row), and it has no **Retry** while another project is on screen. On a phone the box shows on the screen in view: the chat, the thread list, or the panel sheet. `web/lib/action-result.ts` decides which answers are failures (`failed`, `refused`, `unsupported`, `offline`, and every HTTP error); a message the server took counts as sent even when its session cannot be woken.

### Clear chat

The project header's eraser button and a session's ⋯ menu **Clear chat** hide the chat before now, after a confirm, on every device. Messages and turns stay on the bus and in the UI archive, and agents still see them. A **Chat cleared** strip above the chat offers **Show earlier**, which brings the earlier chat back. The `clear-history` action stores one marker per project or session chat in the UI history database (`cleared` in `web/server/history.ts`); the snapshot's `cleared` field carries it and `afterClear` in `web/lib/project-feed.js` filters messages and activity rows by time.

### Read state

The conversation shows the live thread. There is no History panel. Read positions are saved per conversation and GitHub account. When GitHub sign-in is disabled, browsers share the operator's read position.

The UI service archives events under its state directory while it runs, including when browsers are closed. After a restart or a bus outage, the first run can recover only the events still available from the bus. Attachment downloads follow the existing attachment cache policy.

### Search messages

**Search messages** in the sidebar (the phone's thread list) finds operator and agent messages in every open project, ended sessions, archived threads and cleared chats included. Every word matches as a prefix and all must appear; words in double quotes match as a phrase. A search uses its first 12 words. A word written without spaces, as in Japanese or Chinese, is found only from the start of its run of characters. The newest 50 matches show their thread, sender, time and a snippet with the match marked. A result opens its thread, session or project chat with the 40 stored messages on each side, scrolled to the message (`&at=<message id>` in the hash); **Show latest** returns to the live chat. Tool calls, subagent rows, receipts, approvals and system messages are not indexed. A closed project's messages are not shown, and a hosted view has no search.

The index is `ui-history/<name>.search.sqlite` in the state directory, an SQLite FTS5 copy of the messages in the UI event history. A worker thread per bus (`web/server/search-worker.ts`) builds it and answers queries. Secrets are masked before a message is indexed, so a masked secret cannot be searched for. The file is a cache: delete it with the UI stopped and the next start rebuilds it. A changed secret or `INDEX_VERSION` rebuilds it too. While it builds, results say that older messages are still being indexed. The build pauses 50 ms between batches of 200 events, so it takes minutes and the history's writer gets its turn. A failed write, as on a full disk, leaves the indexed messages searchable and is tried again after 2 s, then 4 times longer each time, up to 5 minutes. Only a damaged file is deleted and rebuilt.

The event history itself is `ui-history/<name>.sqlite`, in SQLite's write-ahead mode: new events go to `<name>.sqlite-wal` and `<name>.sqlite-shm` stands beside it. Copy or move all three together, with the UI stopped. The search worker moves the log into the file after every 1,000 events. If it cannot, because it died or a long read is in the way, the server does it itself once the log reaches 64 MB. Where write-ahead mode cannot be used, the history opens in SQLite's rollback mode as before. A power cut can lose the last stored events; the next start reads them from the bus, which keeps events for `TEMMO_BUS_RETENTION_HOURS` (7 days by default). Read marks and cleared chats from those last seconds exist only in this file, so they are lost.

Thread topics are open only while someone reads the thread, so the server fetches the posts of threads with new activity once a minute, and after a search when the last fetch is over 5 seconds old (`web/server/thread-post-archive.ts`). A search never waits for that fetch, so a post from an unopened thread can take a minute to be found.

### Subagents

Each subagent run folds into one collapsed row in its parent's thread, **Subagent · <type> · running/done · N steps** (N counts tool calls); tap it to show that run's rows indented below it. A step is one tool use: its call row, or its result alone. The page remembers which runs are open until it reloads.

A run is **running** while it has a row from the last 2 minutes, **idle** after that, and **done** at its stop row, at the parent's `<task-notification>` prompt with that `<task-id>` and a final `<status>`, or when the parent's Agent tool result says `"status": "completed"`; that result's `agentId` also gives the run its description. The "N subagents" badges on Home count running runs only.

The session's **Subagents** tab lists each run: type, parent session, running or done, step count, description, start time and last action. Tap one to see only its rows (`&tab=subagents&run=<id>`).

A run row's **Go to subagent** button, and a run row in the thread sidebar, open the run's transcript as the main chat: `level=session&session=<parent>&subagent=<run id>`. A bar above the chat names it (**Subagent · <type> · <description>**, then its state and step count) and its **Back** button returns to the parent session's chat; browser back does the same. The chat shows the run's start, texts, tool groups and stop row. An open side panel stays beside it. A run no longer in the recent activity shows "That subagent run is not in the recent activity."

A tool group that holds a `spawn_agent` call gets a **Go to spawned agent** button per child address its result names (`status`, `session` in `lib/spawn.ts`); it opens that child's session chat.

On 2026-11-21 the `ai-collab-temmo--activity` topic held only `tool_result` rows inside subagents and no `tool_call`, `text`, or subagent start/stop rows at all: none of Claude's `"async": true` registrations (PreToolUse, MessageDisplay, SubagentStart, SubagentStop) had published, so runs showed 0 steps before the step-counting rule above.

## Composer

The line above the box names where a post goes: **Everyone in <project>**, or **Direct to <name>** with the session's short name. Hover it for the raw address.

Type `@` or tap **Mention** to tag a session or harness in a post. A tagged session also gets the post in its direct chat. A tagged harness (`@codex`) gets it in each of its running sessions; with none running, the UI starts one at the project's default start place (defaults.json `startPlace`; see [Configuration](configuration.md)), or posts why not when that place is OpenShell and there is [no sandbox](#when-there-is-no-sandbox), with the post as its first prompt, at most one start per 10 seconds. A tag posted in a thread's composer starts in the thread's worktree and joins that thread, so it never opens a new one ([Threads](threads.md)). The picker matches fuzzily on address, session name, harness and model, and lists `harness:model` options: `@codex:gpt-5-codex` always starts a new session with that model, if the harness lists it (else the toast says `unknown model`). A post whose tags are **all** `harness:model` starts those sessions and reaches nobody already running: its envelope carries `startOnly`, so no hook, waiter or runner delivers it to a running session (a post that also tags a plain harness, a session or a team is an ordinary post). The toast says what each tag did. Tap a session in the sidebar (the menu on a phone) to chat directly. For a locally registered session, pending direct messages appear in **Queued messages** above the composer. **Edit** updates the text, **Cancel** removes the message from delivery and marks it **Canceled** in the thread. **Send now** marks the message urgent, requests a poll at the next hook, and attempts to wake an idle session. These actions use the shared local inbox state and are available until a delivery path claims the message. Tap **Reply from the composer** under a question to answer an MCP question on the broadcast topic. Mention options, the session picker, and the sidebar show when each session and harness last sent a `msg` envelope (`3m ago`, `never`), computed from history the server already holds. Every age on every page rounds down (`web/lib/age.js`): 90 minutes reads `1h ago`.

The composer's **Attach image**, **Mention** and **Actions** are icons; **Send now** gains its label while the agent works.

In a session chat, **Actions** opens the slash commands this session's harness supports (a bottom sheet on a phone, 44 px rows). A command that takes arguments opens a submenu of its values, so `/mode` lists the modes the approval card's mode menu lists (`web/lib/approval-mode.js` `cardModes`: the harness's runner modes, full-access only in OpenShell, from the snapshot's `runnerMode`) and `/team-permission` lists teams, then modes; tapping a value sends the whole command. **/afk** lists on, quiet, off and auto and sends `/afk <mode>`, which sets AFK mode for every project; **auto** opens a submenu of its scopes (risky, all, choices) and sends `/afk auto <scope>`. Commands the harness lacks are listed, disabled, under **Not available for <harness>** with the reason from `web/lib/slash-commands.js`. A session outside the runner also lists its runner-only commands there (`/mode`; `/permission` on Codex, OpenCode and pi; `/model` on Claude, pi and Cursor), because the server refuses them. In OpenShell `/mode` and `/permission` list only the values that set full-access. Below 640 px the **Mention** button shows only its icon so the row fits at 360 px. The `/mode` row shows a badge with the routed session's live mode, and its submenu checks that mode; the `/mode` and `/permission` typeahead marks the same value **now** (`markCurrent` in `web/lib/slash-commands.js`). Each agent's menu follows the agent the composer routes to. A terminal session's live mode is unknown to the UI, so nothing is marked there. Source: `web/app/composer-actions.tsx`, `web/lib/composer-actions.js`.

The list that typing `/` opens says **Not available for <harness>** beside each such command too. Both menus name the harness by its product name (`HARNESS_LABELS` in `web/lib/new-session.js`), so `cursor` reads **Grok**.

A tag that starts nothing says so in the chat, not only in the small note on the post. When a start is refused (the project is paused, the model is unknown, the harness is not available here, a second start inside 10 seconds, a failed spawn), temmo posts a system message from the operator address in the chat you wrote in, for example `@cursor:grok-4.7-medium did not start: New work is paused for this project. Resume new work to start it.` In the project chat it carries `startOnly`, so no running agent reads it. When a tag-started session ends with a usage-limit or plan-limit error and no reply, the same kind of message names the harness and the reset time if the error gives one (`@codex:gpt-6.2-sol ended without a reply: Limit reached · codex:gpt-6.2-sol · resets 13:14.`). It reads the session's log with the shared classifier in `lib/limits.ts` (`lib/start-limit.ts`); it starts no fallback, and the limit fallback chain is unchanged. The watcher lives in the UI process, so a UI restart while the session runs drops that notice.
The picker also lists each open subagent run as `@session/run`; the post goes to its session with `for_subagent`, and the session relays it to the run.

A sent message shows in the chat at once with a clock. The server's copy replaces it when the stream returns it; a failed send removes it and gives the text back to the composer. A message with an image appears when the server has stored the image.

## Teams

Teams are named rosters of `harness` or `harness:model` members (for example `light-team: [claude:haiku, codex:gpt-5-codex]`). Create them with **Teams → Create** in the sidebar, `temmo team create`, or a `teams` object on the project's `projects.json` entry; global defaults come from `~/.config/temmo/teams.json` and project names override.

The mention picker lists configured teams. Post `@light-team <task>` in the project chat to start a new Claude orchestrator with the roster and instructions to split work using `team_start` / `team_status` (MCP or CLI). Post the same tag in a session chat to make that session the orchestrator; it receives a direct message with `for_team` set. The CLI mirrors MCP: `temmo team list|create|delete|start|status`. Member sessions are recorded under `$TEMMO_STATE_DIR/<project>/teams/<name>.json`.

## Patterns

The Patterns page (the project's **Teams** view, in the rail on a computer and the bottom bar on a phone) lists patterns, teams and recent runs. Open a pattern to see its roles, graph, handoffs and runs; **Raw** shows its `team.dot` text. **Edit** opens the DOT editor for a project pattern: a graph above the text on a phone (390 px), side by side on desktop. The graph redraws about 300 ms after each edit; a parse error shows its line and that source line. **New team** starts from the shipped template. Details: [Teams and patterns](teams.md).

**Send now** adds `urgent: true` to the send request. While a session's turn runs, the button's description says what it does there: adds to the running turn (runner-held Claude, Codex, OpenCode, pi), cuts it and starts the next one (runner-held Cursor), or reaches the agent at its next tool call (a session outside the runner). `web/lib/harness-caps.js` mirrors the adapters' `steer` capability, and `test/harness-caps.test.mjs` fails when it drifts. From 768 px up it is a line under the composer. On a phone it is for screen readers only, and a running Cursor turn alone shows **Send now stops the current turn** beside the destination once there is something to send. A project or thread chat has none. A message whose envelope has `urgent: true` shows ⚡. A queued message has the same **Send now** button: it marks that message urgent, and a runner-owned session steers it or cuts the turn so the message does not wait for the turn to end. See [Urgent messages](messaging.md#urgent-messages-send-now).
When a direct phone message targets a Claude or Codex session with a visible draft in a local tmux pane, the composer holds the message before publishing. Tap **Send anyway** to publish it immediately, or use **Send** again after clearing or submitting the terminal draft. The check is best effort and uses the terminal cursor row.

The AFK control follows the title in the header of every screen, the phone's thread list included, except a phone's chat and a chat's narrowest column; one control is on screen at a time. A phone's chat keeps one icon in its header, so **Away** and its state (Off, On, Quiet or Auto) come first in that menu; in any state but Off, the menu button names the state and carries a small muted dot. It shows the current state in words and whether you hold it. On a phone the button reads only **Away**, **Present** or **AFK off**; the full label stays its accessible name, and until the mode loads it reads **AFK…**. The reason (for example, the last prompt typed at a terminal) stands beside it from 1024 px where the header has room, except in a session chat, and is the first line of its menu at every width. **Automatic** follows the prompts you type at a terminal ([Detection](afk.md#detection)); **Hold present** and **Hold away** override it. The same menu sets what agents do while you are away and the idle minutes. **Actions** › **/afk** holds `on`, `off`, `quiet`, or `auto` with a scope (`risky`, `all`, `choices`; see [Auto mode](afk.md#auto-mode)). Each change publishes a mode record to the broadcast topic of every project. The latest mode envelope in history is the current mode (none means `off`); the chat never shows mode envelopes. See [AFK mode](afk.md).

## Start a session from the phone

Each project in the sidebar has a **+** button that opens the **New session** panel, a composer shaped like Cursor's new-agent composer. The prompt box comes first (placeholder **Plan, search, build anything**), and under it one row of pills: **mode** (Agent / Ask / Plan) and **model**. Below the card a toolbar says where the session starts: an **Environment** select (Local folder / New worktree / Existing worktree / OpenShell) and a **branch** button beside it. Enter sends and Shift+Enter inserts a newline on a keyboard; on a phone Return types a newline and the round arrow at the bottom right of the box sends. Below 640 px the pills have their row to themselves, and the last row holds **Add another agent** on the left and the two start buttons on the right (`web/app/start-buttons.tsx`). The model list is searchable and grouped by harness, the harness comes from the chosen model rather than from text typed into the prompt, and the panel opens the session's chat once it reports.

**Start and add another** (the list icon, or Ctrl/⌘ + Enter) starts the thread and clears the prompt, but keeps the panel open with the same project, place and model. A line below names the thread it started, with **Open** once the session reports. A failed start keeps the prompt.

**Add another agent** gives the same task to up to three agents (docs/threads.md "Compare attempts"). Each extra agent has its own model picker and a remove button; mode, permission and code mode leave the row, and the place is the sandbox for all. A line says how many agents will run, that one more reviews the results when you compare them, and whose usage they spend: your plan, or for OpenCode the model you pick. The thread then opens with a card per agent: its name (its model, see docs/threads.md "Compare attempts"), where it really runs, what it does, and the Build / Check / Review / Land bar. The button shows only for a git project and outside an existing thread. When all have stopped, **Compare** shows the reviewer's suggestion, the differences, the checks and the size of each change, with the files under **Code**. **Keep** in the footer asks once and closes the other agents; the suggested one is the filled button. **Send a follow-up** under it (beside it from 640 px) opens the composer with **All** or one agent to pick; Compare returns when the agents stop, and a new review starts by itself if they changed anything.

Text drafts, in the chat composer and in New session, are stored on the device (`localStorage`, one `temmo:draft:` key per conversation) 300 ms after typing stops and when the page is hidden, so a reload or a dropped background tab keeps them. Images are not stored. A draft goes when it is sent, after 30 days, past the newest 200, or at sign-out.

The header line reads **Start in** and then the project, which is a picker: choosing another project reopens the composer there with the prompt typed so far, so starting a chat in a different project needs no trip to the sidebar. Each row of that picker shows what is running in the project (`3 running · 1 idle`, `web/app/thread-sidebar.tsx`), and the same counts sit under each project on Home (`web/lib/project-rows.js`). A project switch resets the thread picker, because a thread belongs to one project.

The thread control beside the project opens a sheet: near full height on a phone, a dialog from 768 px. **New thread** comes first, then a search over title, purpose and branch, then the project's threads under **Waiting on you**, **Working** and **Quiet**. **Finished** (settled and snoozed threads) starts folded. Each row gives the title, the state in words, the last activity, how many agents the thread has and how many run now, and its branch, or its folder when git names no branch for it (`web/lib/thread-choice.ts`, `web/app/thread-picker.tsx`). Up and Down move, Enter picks, Escape closes, and focus returns to the control. The new-thread screen has no **Tasks** button in its header; a project's tasks and their graph are on its Tasks page and in the project chat's Tasks panel.

The panel opens on the newest model you picked in this project whose harness can start here and lists it, else on `defaults.json`'s `startDefault` (built in: `cursor:deepseek-v41-flash-1017-high`) when that harness can start here and lists the model, else on the first startable harness with its first listed model. The model menu lists your last 5 picks in the project and then the default ahead of the other models, and opens on the current one; the picks stay on the device. The mode pill lists only the modes the chosen harness has, each mapped to that harness's own read-only switch, and Agent (the normal, editing mode) adds no flag:

| Harness | Ask | Plan |
|---|---|---|
| Claude Code | — | `--permission-mode plan` |
| Codex | — | `-s read-only` |
| Cursor | `--mode ask` | `--mode plan` |
| OpenCode 2 | — | `--agent plan` |

An Agent start also shows a **permission** pill (shield icon) with the mode the session will run in: the project's or global `permissionDefault`, else Claude's `claudePermissionMode` or `supervised` ([Configuration](configuration.md#auto-join-every-repo-defaultsjson)). Its menu lists the runner modes the chosen harness has on the host; a pick applies to this one start and is sent as `permissionMode`. Full access reads **Full access to this machine** there, whatever the harness calls it; an OpenShell start shows a fixed **Full access inside the sandbox**. The started status line names the mode the session got, and warns when the harness took a safer mode than the one configured (`cursor has no auto; started supervised`). `GET /api/permission-default[?project=<name>]` answers the settings and each harness's resolved mode for a later Settings page.

The branch button shows for every place where the project is a git repo and `git` is installed. On Local folder it lists the same branches as New worktree, and picking another one switches the start to **New worktree**; a line below says so and offers the way back. The shared folder never changes branch. On OpenShell the start stays in the sandbox: the runner makes the worktree at the picked base and the sandbox gets that worktree. Only choosing another environment by name leaves the sandbox.

The branch button reads `main` for the folder, `from main` for a new worktree and OpenShell, `feat/x from main` once a new branch is named, and the worktree's folder name for an existing worktree. For New worktree and OpenShell it opens a search of the project's local and remote branches, newest commit first; the server filters and caps the list at 50 and marks the matched text. Choosing a branch makes it the base. Typing a name no local branch has offers **Create branch \<name> from \<base>**. Typing `#123` offers that pull request's head when `gh` is installed, disabled until the PR's commit is fetched; without `gh` the row is absent. For Existing worktree the same button lists the project's linked worktrees with their path and `dirty`, `locked` or `detached` marks, and Send waits until one is chosen. Arrows move, Enter chooses, Escape closes; on a phone the list opens as a sheet and every control is 44 px tall. The toolbar reads `GET /api/refs?project=<p>&kind=branches|worktrees&q=<text>` (`git for-each-ref --sort=-committerdate refs/heads refs/remotes` and `git worktree list --porcelain`; refused in hosted mode).

The environment select lists only the places the project's snapshot reports: the folder always, a new git worktree when the root is a git repo and `git` is installed, and the OpenShell sandbox when `TEMMO_OPENSHELL_SANDBOX` names one and `openshell` is installed, or when the root is a git repo, `openshell` is installed and the runner's control socket exists. It preselects `defaults.json`'s `startPlace` (default `openshell`) and offers OpenShell only to a harness that can run there; the panel always sends the chosen place. A start that names no place gets `startPlace`; [When there is no sandbox](#when-there-is-no-sandbox) says what happens where that is OpenShell and it cannot be used. The server accepts only a project name from `projects.json` and one of `claude`, `codex`, `cursor`, `opencode` that is in the project's peers and on `PATH` (plus Node's directory and `~/.local/bin`). The only path it takes from the client is `worktreePath`, and only when it equals a linked, non-prunable entry of `git worktree list` for the project; `base` must resolve with `git rev-parse --verify --end-of-options <base>^{commit}` and `branch` must pass `git check-ref-format --branch` and not exist yet. Each is refused when it starts with `-`, holds whitespace, a control character or `@{`, or names a place that cannot take it (the folder, or a `worktreePath` with OpenShell). It spawns the harness detached, with `shell: false`, in the project's `root`, at most once every 10 seconds:

| Harness | argv |
|---|---|
| Claude Code | `claude --bg [--worktree <name>] [--permission-mode plan] [--model <m>] <prompt>`; with a `base` or `branch`, `--worktree` is dropped and Claude starts in a worktree git made (Claude's `--worktree` takes no base ref) |
| Codex | `codex exec --json [-s read-only] [-m <m>] <prompt>` |
| Cursor | `cursor-agent -p --trust --output-format stream-json --workspace <root> [--mode ask\|plan] [--model <m>] <prompt>` |
| OpenCode 2 | `opencode run --format json [--agent plan] [-m <provider/model>] <prompt>` (cwd is the root or worktree; the run uses OpenCode's background server, where the plugin runs) |

Slash commands in a session chat: `/permission <mode>` takes a runner mode (`supervised`, `accept-edits`, `auto`, `full-access`) or `auto-afk`, for every harness; Claude's `default`, `acceptEdits` and `bypassPermissions` map onto runner modes, and replies and errors use runner names. A runner-owned Claude, Codex or OpenCode session changes at once, as `/mode` does (`auto-afk` is `supervised` while AFK is on, quiet or auto). A terminal Claude session stores the Claude name in its registry entry for its next start or wake. While that name differs from the running mode, the next phone approval card reads "Allow · switch to <mode>", and its Allow also switches the running session (a `setMode` update in the `PermissionRequest` hook answer; `lib/approvals.ts`). A terminal Claude session in Claude's auto mode posts no approval cards: Claude's own prompt handles what auto mode does not approve. A terminal Codex or OpenCode session, and any Cursor session, refuses it: a Cursor mode is a launch flag, so pick it when the session starts. `/afk on|off|quiet` or `/afk auto [risky|all|choices]` in any chat sets AFK mode for every project, as the sidebar switch does. `/team-permission <team> <mode>` asks the operator to Apply or Cancel on a phone card and rewrites that `team.dot`'s `permission` attribute only on Apply. `/permission` refuses `full-access` outside OpenShell with "full-access runs only in openshell; set TEMMO_ALLOW_HOST_AGENT=1 on the runner to allow it on the host" unless the runner has that variable; `/team-permission` takes Claude values and refuses `bypassPermissions` outside OpenShell. `/mode <mode>` changes a runner-owned Claude, Codex or OpenCode session's mode at once (a runner mode, or a Claude name such as `default`); the runner refuses `full-access` outside OpenShell unless `TEMMO_ALLOW_HOST_AGENT=1`, and a terminal session gets "needs a runner-owned session". `temmo mode <peer#session> <mode>` does the same from a shell and refuses inside an agent session.

The start request body is `{project, harness, prompt, model?, startMode?, place?, worktree?, openshell?, base?, branch?, worktreePath?, permission?, noSandbox?}`; `noSandbox: true` is the person's yes to run this one start in the project folder when no sandbox is usable; with `place: "worktree"`, `base` and `branch` give `git worktree add -b <branch or temmo/<harness>-<stamp>> <root>/.claude/worktrees/<name> <base commit>`, and `worktreePath` starts in that existing worktree instead; with `place: "openshell"`, `base` and `branch` make the worktree the sandbox gets, always through the runner (also when `TEMMO_OPENSHELL_SANDBOX` names a shared sandbox) and in Agent mode only, and `worktreePath` is refused; `place: "folder"` refuses all three; `permission` is a Claude permission mode for that launch, refused for `bypassPermissions` outside OpenShell and with code mode or an OpenShell place (`startMode` is the mode pill's `agent`, `ask` or `plan`, and an unnamed mode is `agent`; `worktree: true` and `openshell: true` choose the place; both at once is rejected). A `startMode` the harness does not have is rejected with 400 before anything spawns. A `model` must be in the harness's allowlist, which the `models` action (`POST /api/models`, body `{}`) returns as `{claude:[...], codex:[...], cursor:[...], opencode:[...]}` (`opencode` is empty unless the project's peers list it, or list nothing). The panel's model pill lists those names grouped by harness; the mention picker in the ordinary chat composer lists the same names as `@harness:model` tags:

| Harness | Allowlist source |
|---|---|
| Claude Code | fixed: the aliases and full ids in the [model configuration docs](https://code.claude.com/docs/en/model-config#model-aliases) (`fable`, `opus`, `sonnet`, `haiku`, `best`, `opusplan`, `sonnet[1m]`, `opus[1m]`, `claude-…` ids) |
| Codex | slugs not marked `hide` in `$CODEX_HOME/models_cache.json` (Codex's model catalog cache), plus `model` from `config.toml` |
| Cursor | `cursor-agent --list-models`, cached a day in `$TEMMO_STATE_DIR/models-cursor.json` |
| OpenCode 2 | first word of each `opencode models` line shaped `provider/model[#variant]`, cached a day in `models-opencode.json` |

Any other value is rejected with 400 before anything is spawned.

The prompt is one argv element, 1-16000 characters (`PROMPT_MAX_CHARS`), and may not start with `-`. No flag skips permissions or the harness's own sandbox. Codex gets one trust flag, `--dangerously-bypass-hook-trust`, because a headless `codex exec` otherwise fires no hooks at all (Codex runs a plugin's hooks only when the interactive `/hooks` review has persisted their trust; see [Install](install.md#codex)). Output goes to `$TEMMO_STATE_DIR/<project>/starts/<time>-<harness>.log`. The child gets no `TEMMO_*` settings, so its hooks find the project from `projects.json` by its cwd, like any session; it gets `TEMMO_WAKE=1`, so its first prompt is not mistaken for the operator at a terminal. The server waits up to 15 seconds for the id the CLI prints (Claude: a UUID in its output; Codex: `thread.started` `thread_id`; Cursor: `session_id`; OpenCode: `sessionID` on its JSON events) and returns the session's public address `harness#label`; the raw id stays in the log. The UI links the session once its `SessionStart` status arrives.

**Where to start.** A second picker offers only the places the server can use:

| Place | Shown when | argv |
|---|---|---|
| In the project folder | always | as above |
| In a new git worktree | `root/.git` exists and `git` is on `PATH` | Claude: `claude --bg --worktree temmo-claude-<UTC stamp> <prompt>` (Claude makes its own worktree). Codex, Cursor: `git -C <root> worktree add -b temmo/<harness>-<stamp> <root>/.claude/worktrees/temmo-<harness>-<stamp>`, then the harness argv with that folder as cwd (and Cursor's `--workspace`) |
| In the openshell sandbox (shared) | `TEMMO_OPENSHELL_SANDBOX` is a valid name and `openshell` is on `PATH` | `openshell sandbox exec --name <sandbox> --workdir <root> --no-tty --no-login-shell -- <harness argv>`, the wrapper wake uses (`lib/sessions/control.ts`) |
| In the openshell sandbox (runner) | no `TEMMO_OPENSHELL_SANDBOX`, a git root, `openshell` on `PATH`, the runner socket present | `POST /v1/sessions` to the runner with `place: "openshell"`: a runner-owned session in the project sandbox `ai-collab-<project>` (see [OpenShell](owned-sessions-contract.md#openshell)) |

The server validates the place against that list; a failed `git worktree add` starts nothing. The branch picker's new-worktree base is a branch, a pull request typed as `#n`, or a commit: a lowercase hex id of 7 to 64 characters that no local branch is named after. The picker offers it as **Start from commit** and the server resolves it with `git rev-parse`, so a commit the repo lacks is refused before anything starts.

**Unverified.** Only fake executables were run (`test/start-places.test.mjs`, and the 390 px browser check). Whether `claude --bg --worktree` works together, whether the sandbox has the project at the same path, and whether hooks inside the sandbox reach `projects.json` and the bus were not checked. Whether `claude --bg` prints the session ID that its hooks report, and whether `cursor-agent -p` runs in a workspace it has not trusted, were not checked.

### When there is no sandbox

With `startPlace` `openshell` (the default), a session is never moved to your project folder silently. The sandbox is unusable when `openshell` is not installed, its gateway does not answer, the runner is not running (and `TEMMO_OPENSHELL_SANDBOX` names no shared sandbox), the project is not a git repo, or the harness has no sandbox install (a [configured ACP agent](owned-sessions-contract.md#acp-agents)). Then:

| Start | What happens |
|---|---|
| **New session** | The composer says why, with the command that installs a missing OpenShell or fixes a stopped gateway, and disables Send. **Run on this machine, no sandbox** allows this one start; the agent can then read and change anything your account can. **Remember on this machine** (off by default) also turns on the setting below |
| A tag such as `@codex` | Nothing starts; a note in the chat says why |
| A pattern saved in `projects.json`, from a chat tag or `temmo pattern start` | Refused with the reason and the setting below; its roles cannot use the runner's sandbox. Where that setting or `startPlace` allows it, the pattern runs and says "Runs on this machine, no sandbox". `team.dot` and built-in patterns run in the runner's sandbox |
| Team member, replacement at a usage limit, any runner request that names no place | Refused with the reason |
| `spawn_agent`, `temmo builder start` | Refused, whatever the setting says |

**Settings > Agents and models > Run without a sandbox** (`defaults.json` `hostStarts`) allows every row but the last to run on this machine without asking; turn it off to be asked again. A start that names Folder or Worktree, a `startPlace` of `folder` or `worktree`, and sessions that already run on this machine are never asked.

**When OpenShell is installed but its gateway is down**, the app and the runner ask `openshell sandbox list` before a start. A gateway that answers again within 5 seconds, as in a restart, does not count as down. OpenShell stays among the places while it is down; an open page asks again every 5 seconds and returns to OpenShell once the gateway answers. A start that names `place: "openshell"` is refused with the command, even with `noSandbox: true` or `hostStarts` on. The command is `openshell gateway add …` when no gateway is registered, `systemctl --user restart openshell-gateway` when this user has that unit, else `openshell status`. With [VM sandboxes](vm-sandbox.md) on, the reason starts with "VM sandboxes are on, but" and the command is for `/dev/kvm` or the `temmo-vm` gateway; the start never moves to a Docker sandbox.

### What each harness needs in the runner's sandbox

The runner starts a new git worktree, uploads a clone of it, and on close fast-forwards the worktree to the commits made inside (loose edits become one `chore(openshell)` commit). A branch that moved on the host keeps the download under the state directory (`$TEMMO_STATE_DIR/sandbox-back/`) and logs its path; the sandbox copy goes when the sandbox's last claim drops, so that download can be the only copy.

All five built-in harnesses run there. The runner uploads the host's own install and login, and writes a network policy for that harness.

| Harness | Install it uploads | Login it copies |
|---|---|---|
| Claude Code | the Agent SDK's bundled Linux binary, else `claude` on `PATH`; `TEMMO_CLAUDE_BIN` names another | `~/.claude/.credentials.json` |
| Codex | the release tree that holds `codex` (`bin/codex` inside); `TEMMO_CODEX_TREE` names another | `$CODEX_HOME/auth.json` |
| Cursor | the CLI tree, about 540 MB, found even when another tool owns `cursor-agent` on PATH; `TEMMO_CURSOR_TREE` names another | `~/.config/cursor/auth.json` |
| OpenCode | the `opencode` binary | `~/.local/share/opencode/auth.json` |
| pi | the pi package; `TEMMO_PI_TREE` names another | pi's `auth.json` and `models.json` |

A configured [ACP agent](owned-sessions-contract.md#acp-agents) has no sandbox install and runs in a folder or worktree. Details per harness: [OpenShell](owned-sessions-contract.md#openshell).

## Move a thread to another model

A session's ⋯ menu has **Move to another model** for a runner-owned session you started. It opens a form above the composer with every other harness:model the project offers; **Move thread** posts `/api/handoff` (`{target, switchTo}`) and the view follows the thread to its new session, which joins the same thread and becomes its lead if the old one led. The item is disabled while a healthy turn runs. A refused move shows the reason and leaves the thread as it was. Moving off Codex in accept-edits or auto, the form says that the new harness does not keep commands inside the folder. A move that outlasts the 5-minute request goes on: the thread follows it when the new session opens, and the old session's log records a failure. [Handoff](owned-sessions-contract.md#handoff-to-another-harness-or-model) lists what happens to a stalled turn, queued messages and approvals. A team role switches model on its run ([Patterns](#patterns)).

## When an agent is not logged in

A session whose agent CLI has no login reads **Waiting on you**, and Decisions lists it. Its chat shows the command to run in a terminal on the computer that runs Temmo, and **Try again**. The runner keeps the message that got no answer: **Try again** sends it again on a harness that reads the login anew, and a message you type instead carries it along. Closing the session drops it.

| Agent | Command | Asked before a start |
|---|---|---|
| Claude Code | `claude auth login` | `claude auth status --json` |
| Codex | `codex login` | `codex login status`; not with `CODEX_API_KEY`, `OPENAI_API_KEY`, or a `model_provider` or `profile` in its `config.toml` |
| Cursor | `<its binary> login` | `<its binary> status --format json`; not with `CURSOR_API_KEY` |
| Grok | `grok login` | no |
| OpenCode | `opencode auth login` | no: it also runs without a login |
| pi | `pi auth login <provider>`, with the provider of the session's model | no: its check needs a provider |
| A configured [ACP agent](owned-sessions-contract.md#acp-agents) | its CLI's own | no |

The composer asks when you choose an agent and when you come back to the page (`/api/login`), and shows the same command without blocking the start. Only the yes or no is kept from what the CLI prints. An agent that cannot open a session without a login, as Cursor, fails the start with the command, and your prompt stays in the composer.

The runner recognizes a missing login by each CLI's own error (`lib/agent-login.ts`). A session the runner does not hold has no kept message: **Try again** sends it the words "Try again".

## Recover a stalled turn

A **Failed** session shows "Failed" and the reason above its messages, with three actions. The project chat shows the same notice for each thread you started whose turn stalled; an agent's child or a team role is left to its parent or run.

| Action | What it does |
|---|---|
| **Restart** | `/api/wake`: cuts the turn and starts the harness again; queued messages go to it |
| **Switch model** | Opens the [move form](#move-a-thread-to-another-model); shown for a thread you started |
| **Check again** | `/api/check`: probes a loopback model again and puts the session back to work if a failed probe had marked it. Otherwise it reports how long the turn has been silent. Shown while a turn is open |

A sandboxed session that is **Failed**, or whose last turn ended with an error, also shows above the message box what of its work is [saved on this computer](threads.md#saved-work) and whether the last save failed. **Continue in a new session** (`/api/continue`) starts a session of the same harness and model in its own worktree and sandbox from that work, puts it in the same thread and opens it. At a session limit it waits in the queue and joins the thread when it opens. One Continue per session starts at a time; one that does not open within 4 minutes is cancelled. The old session and its sandbox stay. The new session reports to nobody when the old one was an agent's child. Team roles and builders continue through their run or task, so they show no notice.

`TEMMO_STALL_MS` and the 3-minute first probe of a loopback model are in [configuration](configuration.md).

## Wake, compact, and context alerts

Each hook records the harness process as its PID plus the process start time (field 22 of `/proc/<pid>/stat`), so a reused PID never counts as the session. A session counts as online only while that pair matches a live process.

| Action | Session running | Session exited |
|---|---|---|
| Direct message (wake) | `queued`: the next hook delivers it | Resume the exact session: `claude --print --resume`, `codex exec --dangerously-bypass-hook-trust resume`, `agent --print --resume`, `opencode run --session <id>` |
| Compact | Codex: `thread/compact/start` over the local app-server daemon when the thread is loaded there and idle. OpenCode: as when exited. Otherwise `requested`: an urgent operator message asks the session to finish its step, and the operator runs `/compact` | Claude: `/compact` through the Claude Agent SDK (`query` with `resume`). Codex: `thread/compact/start` over `codex app-server`. OpenCode: `opencode api session.compact --param sessionID=<id> --data {}` (the server's `POST /api/session/:sessionID/compact`). Cursor: `unsupported` |

For OpenCode the recorded process is the OpenCode server that runs the plugin (the background service, or the TUI's private server with `--standalone`), so a session counts as online while that server runs, like an idle Claude session in its terminal.

The wake banner disappears once the session reports a hook or status after the wake began, or is online again after the wake finished; a failed wake keeps its Retry, hidden while the session is online. A direct message to a running session returns `wake: {status: "online"}` with no note; its ticks show delivery.

Compacting a running session, per harness:

| Harness | Outside trigger | What Compact does |
|---|---|---|
| Codex | The TUI attaches to the local app-server daemon (`daemon_auto_start` in `codex features list`); `codex app-server proxy` connects another client to it. The protocol (`codex app-server generate-json-schema`) has `thread/loaded/list`, `thread/read` (status `idle` or `active`), `thread/resume` ("If thread_id identifies a running thread, app-server rejoins that thread"), and `thread/compact/start`. | Lists loaded threads; if the thread is loaded and idle, rejoins it with only its id and compacts it. A busy thread or one outside the daemon gets the urgent request; press Compact again once its turn ends. |
| Claude Code | None documented. [Hook outputs](https://code.claude.com/docs/en/hooks#precompact-output) cannot start a compaction (PreCompact only shapes one), a Stop `reason` is text for the model, and `/compact` runs only when typed in the session or sent from [Remote Control](https://code.claude.com/docs/en/remote-control). | Urgent request; run `/compact` in the terminal or from Remote Control. |
| Cursor | None found. `cursor-agent --help` and `cursor-agent acp --help` list no compaction command or flag; the ACP handler bundled in cursor-agent 2026.11.22 dispatches `session/new`, `load`, `resume`, `fork`, `list`, `status`, `prompt`, `cancel`, `set_mode`, `set_model` and `set_config_option`, with no `session/compact`; no `/compact` command string appears in the bundle. Not run against a live session. | Urgent request; run `/compact` in the session. |

### Compact on a runner-owned session compacts in place

A session the runner started (an owned session) has a live handle, so Compact runs the harness's own trigger there
instead of asking the agent by message. The runner's control socket serves `POST /v1/sessions/:harness/:label/compact`,
and the UI's Compact button and `/compact` reach it first; a terminal session, which the runner does not own, still
falls back to the paths above.

| Harness | In-place trigger | Reported |
|---|---|---|
| Claude Code | `/compact` typed into the live Agent SDK query (a local slash command: it bypasses the loop and emits `local_command_output`). | The `compact_boundary` `pre_tokens`/`post_tokens`. |
| Codex | `thread/compact/start` on the session's own thread over its app-server. | The compaction turn's first and last `thread/tokenUsage/updated` totals. |
| OpenCode | `POST /api/session/<id>/compact` (`session.compact`), the same call the terminal path makes. | No counts the service returns; the timeline shows its `session.compaction.*` rows. |
| Cursor | None; the runner answers `unsupported`, and the UI keeps the request-and-retry path. | — |

A Compact during a running turn is refused with `The session is mid-turn; compact it once the turn ends`, so `/compact`
never lands in the middle of the agent's step. The compaction never opens an AG-UI run of its own; the adapter still emits
the `compact` step so the timeline and the compaction map show it.

temmo never writes another process's transcript or rollout files.

**Unverified.** The live Codex path ran only against a fake daemon proxy; no real running thread was compacted, and whether the daemon rejects `thread/compact/start` when a turn starts between `thread/read` and the request was not checked. The in-place Claude path was checked against a fake SDK query that answers `/compact` the way the CLI does, and the OpenCode path against a fake service; neither ran against the live harness.

Concurrent requests for one session share a single run. A wake and a compact never run at the same time. The child gets no `TEMMO_*` variables. Its own hook reads the private project config.

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_WAKE_RUNNER` | `host` | `host` runs the harness directly. `openshell` runs it with `openshell sandbox exec`. |
| `TEMMO_OPENSHELL_SANDBOX` | — | Sandbox name, required when the runner is `openshell`. |

Context alerts post one context alert to the broadcast topic each time a session's current context rises above 200,000 tokens. A sample of 200,000 or fewer re-arms the alert, and a failed publish retries on the next sample. Agents skip these envelopes. The sources are the harnesses' own counters, read locally:

| Harness | Source |
|---|---|
| Claude Code | Last assistant `usage` in the transcript: `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` |
| Codex | Last `token_count` event in the rollout: `info.last_token_usage.total_tokens` |
| Cursor | `preCompact` hook `context_tokens` (sampled only before compaction) |
| OpenCode 2 | last `session.step.ended` event's `tokens`: `input + cache.read + cache.write`, passed as `context_tokens` |

## Settings

Settings is one scrolling page at `#level=settings`, with every group on it at every width (`web/app/settings-page.tsx`; groups and search words in `web/lib/settings-sections.js`). `#level=settings&section=<id>` opens it at that group, with focus on the group's heading (`web/app/settings-scroll.ts`). Back leaves Settings; it does not step through groups.

- **Search** stays under the header. It matches the start of each word against group titles, setting titles, descriptions, options and a few other words per setting ("logout" finds Sign out). A match on a group's title shows the whole group. Escape or Clear ends it. A new setting needs its words in `SETTINGS_SECTIONS`; `test/settings-page-browser.test.mjs` fails when the page shows a title or description the search does not know.
- **Desktop:** a side column links to each group and marks the one in view.
- **Folded:** Lessons and Closed projects start closed with their count. The lessons load when the group opens or a search starts; the count comes from `GET /api/lessons?count=1&project=`.
- **Loading:** each setting loads and fails by itself, and keeps the height it last had in this tab while it loads.
- **Groups:** Notifications (phone alerts, and this device's push with its test), Appearance (theme), Agents and models (fallback order, limit action, concurrency limits, run without a sandbox), Pull requests (auto-merge), Previews, Scheduled jobs, Lessons (one project at a time), Closed projects (reopen), and Account (the signed-in user, this server's address, Sign out; in the Android app, Change server).
- Closed projects shows only when one is closed. Account shows when someone is signed in or the page runs in the Android app.
- Change server (Android app only) returns to the address form. The app forgets the old server's cookies and push subscription only once a different address is saved. An app that predates the message does not list the button; the page says to long-press the app icon and choose Change server (`PageMessage.ChangeServer` in `android/app/src/main/java/io/github/bcmyguest/temmo/Messages.kt`).

A project's own entries sit under **More**, beside **Project chat** on the phone's Threads page, and in the sidebar's project switcher: Project chat, Teams, All sessions, History, Archive inactive (asks first), Project info, and on a managed project Request an outcome, Close project and Delete project (asks first) (`web/app/project-menu.tsx`, `web/lib/project-menu.js`).

Each project shows its factory state in words, **Factory on**, **Factory off** or **Factory draining**, on the Home project rows, on the Projects page and in the header of the project's pages; a scheduled factory reads as on. Tapping it opens the Factory page. A phone's chat header has no room for the word: the project chat shows the factory's status line instead, and a thread's or session's chat shows neither. The word reads the factory data the page already has; it sends no request of its own.

## Decisions

**Waiting on you** is one list with one count (`waitingItems` and `attentionCount` in `web/lib/attention.js`, filled per project by `projectWaiting` in `web/server/ui.ts`). It holds open approval and choice cards, unanswered `ask_question` questions, usage-limit cards, suspended pattern runs, run-in-terminal requests, unanswered task questions (`task ask`), and builds in `review` whose packet can still be accepted or returned. A prompt only the agent's terminal can answer is listed without answer buttons and says so; on a hosted server a usage-limit card says to answer it on the agent machine. A task question stays whatever became of its asker, because the answer goes to the task store. When a session crashes or its worktree is gone, its questions, usage-limit cards and sandbox proposals stay and its tool permissions leave, since no process receives them. A packet whose branch has moved leaves the list. The Decisions page (`#inbox`), the bell, Home, the project switcher, the sidebar and bottom-bar counts and the menu show the list for every project; the [Agenda](#task-board), the thread list's **Waiting on you** group and the menu's Tasks row show the current project's part. Every count reads "N waiting on you"; **Decisions** names that page only. A thread-list row or a Home card marks a session, so under the rows a link such as "5 more in Decisions" opens the items no row shows; the heading stays when only reviews wait. An AFK hold has a row but nothing to answer, so alone it shows no number. A review joins the list without a phone notification.

A question or approval stops counting once its agent posts again (`latestPosts`, `pendingBySender` in `web/server/ui.ts`): a prompt answered in the agent's terminal leaves no reply on the bus, and the agent only posts again once it has moved on. An `ask_question` the asker still lists in its open-question file (`<session>.questions.json`, `lib/questions.ts`) is the exception: it stays until an answer, a skip or the end of its runner session, whatever the asker posts meanwhile.

**After a tap** every answer button of that request locks at once, so one answer is sent (`web/lib/answers.ts`, used by every card through `useAnswers` in `web/app/answer-line.tsx`). The tapped button reads "Allowing…", "Denying…" or "Sending…"; the result, such as "Allowed once", shows only after the server accepted it, and an older state does not reopen the card. A failure opens the card with its text and picks and the line "Not sent: <reason>. Try again." After 15 s without an answer the page reads the request's state for up to 8 s before it offers the choices again. A request that was answered elsewhere, expired or was withdrawn closes and says so. A task answer names the question it was given to (`asked`, the question's `at`), so a repeat cannot answer the next one.

**Skip** dismisses a decision without answering it. It sits on every decision row, on open approval and question cards in chat and on Home, and beside **Answer** on a question. In Decisions and the Agenda it sits inside the card it dismisses. Each card there also says who asked and how long ago, with a link to the asking session. An answer to a request that has already ended is refused with "Already answered or expired. Nothing was sent. Open the session to see what the agent did." `POST /api/skip` takes `{project, id}` for a card or `{project, taskId}` for a task question:

| Decision | What Skip does |
|---|---|
| Permission approval or `AskUserQuestion` choice | Publishes `approval-end` with reason `skipped` from `operator` and no reply. The waiting hook returns no decision, as on `afk-off`, so the harness shows its own terminal prompt; nothing is allowed or denied. |
| Prompt open in a terminal (view-only card) | The same `approval-end`, in any AFK mode. It only dismisses the card: the terminal dialog stays open and usable, and nothing is allowed or denied. |
| `ask_question` question or choice | The same `approval-end` removes the card from the queue and clears its wait. The tool returns `status: "skipped"`, or the Stop hook resumes the agent with a skip notice if it was waiting. |
| Usage-limit card | The same `approval-end`, and the stored card is marked skipped, so no pick is accepted. The next report of that window opens a fresh card. |
| Task question | Clears the question (as `task_update clear_question`) and adds the progress line `Skipped by operator`. Nothing goes to the channel. |
| Suspended pattern run | Not offered: the run has no prompt to fall back on. Resume it, or leave it waiting. |
| Build to review, run-in-terminal request | Not offered: accept or return the build; run or deny the script in the session. |

A closed card shows **Skipped**. A second Skip, or an answer after a Skip, returns 409. A runner-owned approval offers no Skip and the route answers 409, because the runner session has no terminal prompt to take over.

## Landing from the phone

An agent finishes a branch with `temmo land finish <branch> --proof <file>`. With a GitHub `origin` and a signed-in `gh` it pushes the branch (never `main`) and opens a draft PR into `main` with the proof in its body, or reuses the open one. Otherwise it files a review packet on the project's task board and pushes nothing. `--landing pr|packet|branch` forces one path; a team sets it with the graph attribute `landing` ([Teams and patterns](teams.md#landing-policy)). `temmo land request <branch>` pushes the branch and opens a ready PR (not a draft); `--proof <file>` puts the commits and the proof in its body. Without flags both commands take the PR title and body from the commits; `--title "<text>"` and `--description <file>` set an author-written title and body instead. The `land` skill (`skills/land/`) tells agents to write both.

**Create PR** in a thread's Diff tab does the same for the thread's branch (`POST /api/land` with `{action: "create-pr", project, thread}`, optional `proof`). It opens a ready PR into `main` or reuses the open one, attaches it to the thread. While the thread has an open or a merged PR, a link to it with its state stands in the button's place; a PR closed without a merge brings the button back. It takes the same sign-in and same-origin checks as the merge, and refuses hosted mode. GitHub only for now: it uses `gh`.

**Open PRs for approved reviews (N)** on Home and Tasks (`POST /api/land-reviews`) opens the PR for each review answered "merge when green" whose branch tip still equals the submitted commit. It never pushes `main` and leaves each task in review; the receipt reads **PR opened**. N counts the reviews it would open a PR for: a green check, no unfinished blocker, and no PR opened for that commit since the server started. With none, the button is hidden.

The Land panel needs `gh` signed in on the host, the host checkout at `/home/b/ai-collab`, and a systemd user manager for the deploy unit. `temmo deploy` needs the same checkout on `main`, Node with npm (`mergeNode` resolves mise's Node when the running one lacks npm) and the deploy lock in the state directory.

**Pull requests** covers every project, not Temmo's alone (`GET /api/pr-flow?project=<p>`). A project's page lists the open PRs into its repository's default branch. Home (`all=1`) lists every repository this GitHub account can merge into, names the repository on each row, and leaves out folders with no GitHub repository. A repository that could not be read is named with its error. The collision matrix shows on the page of a project whose default branch is `main`. The list never waits for it: git compares the PRs behind the answer, and the table reads **Comparing these pull requests…** until it has. If git cannot compare them, the page says so and git tries again a minute later. A page that lists more than one repository starts no comparison. While GitHub is asked, the page shows the last list the server read (`GET /api/pr-held`), dated in a line above it; after a server restart there is none, and the page says **Loading PRs…**.

**Approve and land** sends `POST /api/pr-land {project, number, headSha}` and runs in that project's checkout. Each repository keeps the same rules: a build review accepted at that exact commit, green checks, and a merge pinned to the commit shown. Only that project's own task reviews count, except in Temmo's own checkout, where every project's do. A repository with no checks cannot land from here.

**Auto-merge** at the top of the page, and in **Settings**, is the operator's switch for **Approve and land**; its explanation folds behind **What auto-merge does**. On, that button hands the PR to GitHub to merge once it is approved at the shown commit, reviewed as low or medium risk, and green. It merges nothing without the tap, and it changes neither auto-deploy nor the PRs agents merge through `harness gate`. The switch is off by default, writes `autoMerge` in `defaults.json` (`PUT /api/auto-merge`, with the sign-in and same-origin checks of the other settings) and applies at once. When `TEMMO_FORGE_AUTO_MERGE` is set on the UI server, it wins and the switch is disabled with that reason. "Not reviewed yet, so no risk level" means no accepted review names this commit.

**Merge now** shows only while auto-merge is off, and only when no direct refusal remains; with auto-merge on, **Approve and land** shows only when the server would merge. A PR that cannot merge shows no button for it, and one line reads "Not ready:" with its reasons, such as "Not ready: not approved yet, checks are failing", so a screen reader reaches every reason. An approved PR with green checks that auto-merge refuses only for its risk adds "To land it anyway, merge it on GitHub or turn auto-merge off." under that line. A PR the merge sweep approved and asked about counts as approved here too, and the answer in Decisions decides it: while the question waits, its card reads "Ready: answer Merge in Decisions" with a link and no button; after **Hold** it reads "Not ready: you answered Hold in Decisions" (`mergeAsk` in `lib/merge-ask.ts`). Both rules read the same refusals (`directRefusals` and `autoRefusals` in `lib/forge.ts`), and the server checks again on the click. A refusal shows in that PR's card and scrolls into view.

`GET /api/land` lists the open PRs into Temmo's `main`: title, branch, `+` and `-` lines, check state, and a link to the PR's files. **Merge** is enabled only when every check succeeded. A PR with pending, failing or no checks cannot merge.

**Merge** sends `POST /api/land {number, headSha}`. It takes the same sign-in and same-origin checks as approvals. The host runs `gh pr merge <n> --rebase --match-head-commit <headSha>`, so a push made after the operator looked returns 409 and merges nothing. After a merge, the UI starts `temmo deploy` as a transient unit with `systemd-run --user --collect`.

### `temmo deploy`

Runs in the host checkout (`/home/b/ai-collab`):

| Step | Result line |
|---|---|
| Another tree is deployed (`--from`) | `skipped: <ref> is deployed; run temmo deploy --main to return` |
| Tracked files changed, or checkout not on `main` | `skipped: <reason>`; nothing pulled |
| `git fetch origin main` or `git merge --ff-only origin/main` fails | `skipped: git fetch origin main: <git message>` or `skipped: git merge --ff-only origin/main: <git message>` |
| HEAD unchanged after the pull | `skipped: HEAD unchanged at <sha>` |
| Runner turns in flight, or the DBOS app version changes | `skipped: <reasons>; --force restarts anyway` (`--if-moved` defers, then drains turns instead: [Auto-deploy on a busy runner](deploy-drain.md)) |
| `npm ci --include=dev`, the build or the UI restart fails | `failed: <step>` |
| The UI verify fails | `failed: UI verify exited 1: <the check that failed and its line, or the errors the page raised>`, without page text or query strings |
| Pull moved HEAD and the deploy succeeds | `deployed "<newest commit message>" and N more (<old>..<new>)` |
| `--from` succeeds | `deployed "<commit message>" (<branch> <sha>)`; a detached checkout shows only the sha |

A deploy builds with `npm run build`, checks again for in-flight turns and a DBOS app-version change, points the deploy link at the tree, restarts `temmo-ui` once, and runs `deploy/verify-ui.mjs` against it. Then the CLI publishes the line to each operator's broadcast topic and writes it to `deploy-last.json` in the state directory. The line travels as a system message from the operator address (`lib/deploy-notice.ts`), the way a compaction request or a pattern-run notice does: the project chat shows it under the system sender, not as a bubble typed by you, and it counts as no operator message for read state, prompts or waking agents. Lines stored before this change keep the sender they were posted with; nothing is rewritten. Last, it restarts `temmo-bus` and `temmo-runner` in one transient unit, so each service restarts once. The Land panel shows the last line. Only a deploy that moved HEAD restarts services. When git cannot list the commits, the line gives the shas alone. A message over 120 characters is cut.

The in-flight check asks the runner socket for sessions in status `running`; a runner that does not answer counts as idle. The DBOS check compares `DBOS_APP_VERSION` in `lib/workflows.ts` of the running tree and the new tree; it reads files only, never Postgres. `--force` skips both checks.

Two deploys never run at once: the first holds `deploy.lock` in the state directory, and a second run prints `skipped: another deploy is running`. The lock records its owner pid. A lock whose pid is gone (a crash) is taken over on the next run.

### Deploy a branch or worktree

`temmo deploy --from <branch|path>` serves another tree, so the operator can try a branch on the phone before landing it. It is a Linux development tool.

- A branch (`feat/x`) is checked out detached in `~/.cache/temmo-deploy/<branch>`, from the local branch or else `origin/<branch>`. Names must match `[A-Za-z0-9][A-Za-z0-9._/-]*` and pass `git check-ref-format --branch`; `main` is refused, use `--main`.
- A path starts with `/`, `./` or `../`. It must be the top of a git work tree whose `package.json` is named `temmo`. The deploy runs `npm ci` and the build inside it.
- A tree under `/tmp`, `/dev/shm` or `/run` deploys with a warning: a reboot deletes it, and the units then fail until the next deploy.
- A tree with tracked changes is refused unless `--allow-dirty`.
- Git and npm run through `execFile` with argument arrays; no value passes through a shell.

The units run the tree through a link, `~/.local/state/temmo/current`. `deploy-last.json` records `ref`, `tree`, `sha` and the commit message as `subject`, so the UI can name the tree. While another tree is deployed, `--if-moved` ships nothing, so auto deploy never pulls the branch back. `temmo deploy --main` returns: it pulls the host checkout, builds only when main moved since its last deploy, and points the link back.

**Updates paused.** While the link points at a tree other than the host checkout, merged changes are not live. Two things say so:

- Every screen of the UI shows `Updates paused, N behind`, the running commit message with its branch and sha, and `temmo deploy --main`. N is the number of commits on `origin/main` that the deployed tree lacks. The UI server fetches `main` and recounts every 5 minutes while a browser is open. The banner shows no number until the first count, or when git cannot compare the two. The banner comes from the deployed tree, so a tree from before this feature shows none, or only `deployed: <ref>`. No UI action returns to main: the UI's own deploy after a merge is a plain `temmo deploy`, which skips during a hold.
- The first auto-deploy tick of the hold, within 5 minutes, sends one message to the operator channel. `deploy-hold.json` in the state directory records that it was sent, so a restart does not repeat it. A deploy or tick that finds the link back on the host checkout deletes the file. Without the auto-deploy schedule there is no message.

One-time setup: `temmo deploy --install-units` writes `deploy-tree.conf` drop-ins for the three units. Each drop-in repeats the unit's effective `ExecStart` and sets `WorkingDirectory` with the host checkout replaced by the link. It points the link at the host checkout and runs `systemctl --user daemon-reload`. The services keep running the host checkout until their next restart. Delete the three `~/.config/systemd/user/temmo-*.service.d/deploy-tree.conf` files and reload to undo it. `--from` refuses until the drop-ins exist.

### Auto deploy

Set `TEMMO_AUTO_DEPLOY=1`, or `"autoDeploy": true` in `defaults.json`, to add a runner schedule named `auto-deploy`. It runs `temmo deploy --if-moved` every 5 minutes with a 20-minute timeout, so a kill never lands mid-install. Without a change on `origin/main`, or while another tree is deployed, it does nothing and publishes nothing. A skip with the same reason as the last recorded result is not published again. The flag is off by default; `TEMMO_AUTO_DEPLOY` overrides `defaults.json`.

## Run in terminal

With `runInTerminal` on in `defaults.json`, a host agent's `run_in_terminal` request appears as a card at the top of the project's screens (a session chat shows only that session's requests) and sends a push like an approval. The card shows the reason, the session, the cwd, the numbered script, and its sha256 with the browser's own hash check. **Run** runs the shown bytes with bash on the host as the UI service's user; **Deny** closes the request. Each request runs at most once and expires after 15 minutes. Only a request waiting for Run or Deny shows as a full card. Running and finished requests fold into one summary line above it, such as `Running 1 · 3 done · 1 failed` (`runSummary` in `web/lib/run-row.ts`); tapping it lists one row per run, and tapping a row opens its card with the script, output tails and exit. Approval comes only from this card over `POST /api/a2ui`; a bus reply cannot run a script. See [Run in terminal](run-in-terminal.md).

## Dev server previews

With **Dev server previews** on in **Settings**, a session can propose a port it serves. Its card carries **Open preview** and **Deny**; after the tap, the session's view and its thread show the reason, the port, the minutes left, an **Open preview** link and **Close**. A closed preview leaves one muted line with the reason, and its old link says the same. When previews, waiting runs and a long draft fill the screen, the cards scroll and the message box stays above the bottom bar. See [Dev server previews](previews.md).

## Usage-limit cards

When a session hits a subscription or usage limit, the runner and the Claude hook act without asking: with `defaults.json` `limitAction` `"wait"` and a known reset, nothing starts — `lib/limit-wait.ts` stores the wait-for-reset plan automatically, posts one line `Usage limit: <agent> continues at <time>.` and the tick carries the continuation out; otherwise the fallback starts. The order is the role or `defaults.json` `limitFallback` (`harness:model`), then Cursor `deepseek-v41-flash-1017-high`, then `opencode/deepseek-v4.1-flash-free`. A builder is retried by its supervisor on that same chain and does not also raise a card. A session that is not a builder gets a new session in the folder it was using, and the channel gets a notice (`Usage limit: continued as cursor:…`) instead of a choice. A choice card is still what `alertLimit` publishes when a caller does not set `auto`, and what the phone shows for a limit that was recorded before this switch. The card names the agent and its `harness:model`, the limit with its window when known, and the reset time when known: `Limit reached · claude:claude-opus-5-5 · 5-hour · resets 18:00`. A plain HTTP 429 with no window, reset or limit wording reads `Rate limited`.

An automatic replacement never restarts a session the chain already showed at its limit. `lib/limit-chain.ts` walks the chain back from the stopped session over the chosen cards' `replacedBy` links (the project's cards, read once) and collects every `harness:model` the chain hit and when each may be tried again: the card's reset, or 5 hours after the report when the reset is unknown. A Claude or Codex limit belongs to the account, so a live entry there skips every model of that harness; an OpenCode or Cursor limit is per model, so only the same `harness:model` is skipped. A passed reset makes the fallback startable again. One chain gets at most 3 automatic replacements (`CHAIN_MAX`), whatever the fallback list says. When nothing is left to start, the window releases as usual and the channel gets one line per chain end, not one per report: `Usage limit: every fallback is at its limit. <agent> waits for you.` An operator's pick on a card is never blocked by the chain.

Sessions of one harness that hit the same window share one card, whatever reset each report knows. Reports with no window share the harness's one unknown-window card (index key `<harness>|unknown` in `limit-windows.json`), so a burst of limited builders yields one `Limit reached · codex · reset time unknown` card, not one per session. The newer card lists every session on a `Sessions:` line and closes the older one (`approval-end`, reason `cancelled`). A Claude overage that is allowed or in use is not a limit.

The card offers up to four replacements, then **Wait for reset**:

- The pattern role's `fallback` (`harness:model`) comes first, when the session's pattern role defines one.
- Then the first listed model of each other available harness (`lib/models.ts`).
- **Wait for reset** stores a plan: one minute after the reset the runner's every-minute tick (`lib/limit-plan-tick.ts`) sends each session on the card one message, "The usage limit has reset. Continue where you stopped.", through the wake path, and the card's option says "Continues by itself at <time>" (or "You continue it yourself" when the reset is unknown, which stores no plan). The strip above the composer shows "Continues at <time>" with **Cancel**, which removes the plan (`POST /api/limit-plan`). A session that is gone, replaced, already running, or that the operator typed into after the pick gets no message; a superseded card sends nothing and a skipped one only when its plan is not automatic; a card sends at most one round, so a limit that hits again opens a normal new card.
- Text typed in **Other** picks a replacement not listed: `harness:model`, or a name matched case-insensitively against each other available harness's listed models (first match in the order claude, codex, cursor, opencode), so `deepseek` starts Cursor `deepseek-v41-flash-1017-high`. The limited harness is never picked. Text that matches nothing is refused with the reason.
- A replacement starts a new session for each session on the card, in the folder that session ran in. A folder that is gone is refused with its path. The handoff prompt quotes the session title and last activity as data, not instructions. The original sessions keep running. Each session's timeline gets a row that links to its replacement.
- A pick closes the card on every phone (`approval-end`, reason `answered`), so no second pick is offered; a second pick returns 409.
- **Skip** closes the card with no pick (`approval-end`, reason `skipped`); see [Decisions](#decisions).
- An untyped alert (the Claude `StopFailure` hook) and a typed one (the runner's `rate_limit_event`) make one card. A typed report from a session on the shared unknown-window card upgrades that card, keeping every session on it; later unknown-window reports join the upgraded card. The project keeps one card per harness and window, whatever reset each report knows: a later report of the same window joins that card and keeps the newer known reset. A known reset time closes the card at that time; an unknown reset keeps it open for 5 hours.
- The alert never starts a harness CLI to list models. It reads the model cache only.

Detection (`lib/limits.ts`). "Typed" means the pattern appears in a type definition; "UNVERIFIED" means no type or source in this repo names it, and the code comment says so.

| Harness | Source | Status |
|---|---|---|
| Claude | `rate_limit_event` with `status: "rejected"`, not on overage (`sdk.d.ts:6224`, `SDKRateLimitInfo` at `:6237`, overage fields `:6243-6246`) | Typed. The `resetsAt` unit is UNVERIFIED: values above 1e12 read as ms, else seconds. The window end is held to at least 5 minutes ahead. |
| Claude | `StopFailure` hook with `error: "rate_limit"` (`sdk.d.ts:10502`; enum at `:3995`) | Typed. It also fires for an API 429 with no plan limit; the card reads `Rate limited` unless its details name a limit. |
| Claude | Failed result text: "usage limit", "plan limit", "rate limit", "quota" | UNVERIFIED |
| Codex | Turn error with `codexErrorInfo: "usageLimitExceeded"`, forwarded in RUN_ERROR metadata by `runner/adapters/codex.ts` | UNVERIFIED: the field name is not in the repo's schema snapshot. |
| Codex | Turn error text | UNVERIFIED |
| OpenCode | Provider error with HTTP 429 | UNVERIFIED. `runner/adapters/opencode.ts` forwards the provider's HTTP status in `RUN_ERROR` metadata (`temmo.status`) and `limitFromRunError` passes it to the classifier. The field names it reads are UNVERIFIED. |
| OpenCode | Provider error text | UNVERIFIED |
| Cursor | ACP error text, error code and data, and the child's stderr tail: "usage limit", "You've reached your usage limit", a 429 with limit wording, or a structured limit code | UNVERIFIED. `runner/adapters/cursor.mjs` keeps `error.code`, `error.data` and a stderr tail on `RUN_ERROR`, and joins them into the message the classifier reads. |

Where detection runs:

- The Claude `StopFailure` hook (`scripts/temmo-hook.mjs`) covers every Claude session that reports to Temmo, including `claude --bg` sessions the phone starts. Its own `error` timeline row is dropped, because the limit row says the same.
- The owned-session runner (`runner/runner.ts`) covers Claude's `rate_limit_event` and every harness's run error.
- Detached `codex exec`, `opencode run` and `cursor-agent -p` sessions started from the phone have no error hook, so no card appears for them.

A phone post as a plain reply does nothing. Answer the card in the web UI, where the pick starts the replacement.

## Plan usage

Home lists **Plan usage** under the sessions: one bar per harness and window, with the percent used and the time to its reset. At `usageWarnPercent` (`defaults.json`, default 90) Home also opens with a warning that names the harness, the window, the percent and the reset. A harness that never reported is named under **No usage reported**, and one whose readings have all ended under **No report for the current window**; neither gets a bar.

A bar is the latest reading on this host. Two accounts on one harness share it, so it can switch between them; the section says so.

| Bar | Harness field | Status |
|---|---|---|
| Claude, the window that currently limits the account | `rate_limit_event`: `rate_limit_info.utilization`, `rateLimitType`, `resetsAt` (`SDKRateLimitInfo`, `sdk.d.ts:6237`) | Typed. The units are UNVERIFIED in the type: temmo reads `utilization` as a fraction. |
| Claude, every window at once | `rate_limit_info.unifiedWindows.{five_hour, seven_day, seven_day_overage_included}`, each `utilization` and `resetsAt` | UNVERIFIED: `sdk.d.ts` omits the field. The Claude Code 2.1.353 binary marks it internal and documents both units. When it is absent, the row above applies. |
| Claude, 5-hour, weekly and each model's week, read while Home is open | The Agent SDK's `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors: true})`: `rate_limits.{five_hour, seven_day, seven_day_opus, seven_day_sonnet, model_scoped}`, each `utilization` and `resets_at` | Typed, marked experimental. `utilization` runs 0 to 100 and `resets_at` is an ISO date, unlike the event above. |
| Codex, the same windows, read while Home is open | `account/rateLimits/read` on `codex app-server`: `rateLimitsByLimitId`, else `rateLimits` | Read from codex-cli 0.171.0; same shape as the notification below. |
| Codex, primary and secondary | `account/rateLimits/updated`: `rateLimits.primary` and `.secondary`, each `usedPercent`, `windowDurationMins`, `resetsAt` | UNVERIFIED: not in the repo's schema snapshot. Read from the types `codex app-server generate-ts` writes in codex-cli 0.171.0. A fraction would look like a low percent, so each Codex bar reads "percent unverified" until a real report confirms the unit (`UNVERIFIED` in `web/lib/usage-view.js`). |
| Cursor, OpenCode, pi | none | No usage field is read. |

- The runner records the latest reading per window in `<state dir>/account-usage.json` (`lib/account-usage.ts`). Reports arrive two ways: a session the runner owns gets one, or the runner reads the plan itself.
- While a Home page is open, the runner reads each Claude and Codex plan every 2 minutes (`runner/usage-poll.ts`), so use outside temmo moves the bars too. The UI server asks at each load and 25-second keepalive of a Home page (`POST /v1/account-usage/refresh`), and the runner paces the reads, one at a time. With no Home open, or in hosted mode, nothing is read. A read sends no prompt and uses none of the plan. Claude answers through an idle open session, else a process that loads no settings, hook, plugin or MCP server and writes no transcript (measured: about 0.8 s and 300 MB). Codex answers through the runner's app-server.
- A failed read keeps the last reading and its age. It is logged once, and the next tries wait 4, 8, 16, then 30 minutes until one works. An API key has no plan limit, so it records nothing and is asked again after 30 minutes.
- A reset is read as Unix seconds or milliseconds. A reset more than 32 days out is unknown, and a percent over 150 is unreadable, because both suggest a wrong unit. The runner logs an unreadable percent, and the bar keeps the last reading marked "latest report unreadable" with its age; with no earlier reading in the window, Home names the window without a bar. A Claude `utilization` sent as a percent of 1.5 or less would still pass as a fraction.
- Recording never waits: when another writer holds the file's lock, the runner logs it and the next report carries the reading. A report leaves the session that carried it alone: an offline session stays offline.
- Codex names a window by its length (300 minutes is `5-hour`, 10080 is `weekly`). Its updates are sparse, so a field an update leaves out keeps its last value. A second Codex limit adds its `limitName` to the bar's name, or "other limit" without one.
- A reading older than 5 minutes, two missed reads, is marked stale with its age. A bar goes away once its reset time has passed, or 24 hours after the reading when no reset was reported.
- An account is shown by its harness name. The account id, email and plan are never stored. A limit's name or id is kept only when it is a plain word (`LIMIT_NAME`), so an address placed there reaches neither the file nor the page.

## History

**History** in a session's menu and in the project's entries (**More**, or the project switcher) opens `#project=<name>&level=compactions`. It lists every agent in the project: harness (its product name), model, the context against the limit (`tokens of window · N to window`, or `N before it compacts` where a [compaction limit](#compaction-limit) applies), and its compactions, clears and model switches on one time axis shared by all rows. The axis runs from the oldest entry (or an hour ago) to now. Markers: solid auto, grey manual, red failed, sky clear, green model switch. The three newest entries follow each card with their times.

Headroom is `window - tokens` and shows only when both are known: Codex reports its window, and Claude, Cursor and OpenCode take theirs from the [model window table](#model-windows). No harness reports its auto-compact point; a Claude session with an auto-compact window set counts to that. The history is the activity kept in memory (500 events per project).

Timeline rows: `Compacted · auto · 182k → 31k · 4 files dropped`, `Cleared · 140k → 0`, `Model claude-haiku-5-5 → claude-opus-5-5`. A compaction's before count and dropped files come from its started row; the after count comes from the runner (Claude's `post_tokens`), so a hook-observed compaction shows no after count.

The session header shows a model picker for runner-owned Claude sessions where its column is at least 640 px wide. While idle, select a model to apply it to subsequent responses on the same SDK query. The runner saves the selection for resume and records successful switches in the timeline. Slash command support is listed below.

## Task board

**Tasks** is one of the project's views on its tab row (see [Project views](#project-views)). It opens `#project=<name>&level=tasks` and shows the project's store as an Agenda, a Board, a Graph or
the Shipped list ([Task store](tasks.md#ui)). The last view and status filter are kept until the page reloads. An old
`#project=<name>&level=project&tab=tasks` link still opens it. The link's badge shows the project's **Waiting on you** count,
or the number of tasks not done when nothing waits (the number the sidebar's strip shows), and its board reads the project stream (`view=board`), so the
store's own file watch keeps it current.

**Agenda**, the default, answers "what waits on me?" first. **Waiting on you** draws the project's part of the
[one waiting list](#decisions), oldest first, with each item's answer controls: approvals, questions, and builds to
review with their diff. Below it, **Working now** (building or review whose owner session or factory run is live) and **Stopped** (the other building or review tasks, with a muted dot, the owner's state and the age: "No agent · 7 days", "Agent idle · 2 hours", "Agent offline · under an hour"; an owner the snapshot does not list reads offline) hold the in-flight tasks; **Blocked** (blocked tasks, and reviews whose branch
moved, which need a fresh build), **Backlog** (open and Ready) and **Done** (latest first) hold the other tasks; Backlog and
Done start folded. A task answered under Waiting on you is not listed again. Each heading shows the full count. A group shows
its first rows (5 waiting, 8 working now, 8 stopped, 5 blocked, 10 backlog, 10 done) and **Show more** adds 20 at a time.
A row names its status only in Backlog, where the group holds two, and names its owner only under Working now; Stopped gives the owner's state instead. A task in review with nothing to judge says why: the build was already accepted or returned, or its branch moved. A card leaves out the raw task id; the detail view keeps it. While the store loads, when it is empty and when it cannot be read, one card says so. An
unreadable store keeps the last good tasks on the page, marked as such, until the file is fixed. Until then the page says that task questions and builds cannot be answered,
disables their controls on a task's own page, and calls an empty **Waiting on you** group unknown.

The board scrolls in its own container rather than growing the page, so it never makes the body jump as cards resize. A
long list stays smooth on a phone because of three things: each card is `content-visibility: auto` (the browser skips
layout and paint for the cards off screen), each card is memoized on the age string it prints rather than the raw clock,
and the board renders ages at a coarse clock — the finest unit any card prints (seconds, minutes, hours, days) — so a
per-second tick rarely re-renders a column at all.

A **review** column holds builds that landed and wait for the operator's verdict (see [Builders](builders.md#review)).
Its card carries the packet as one line — short commit, `+n −m`, file count, and *waiting for you* or *branch moved* —
and opening the task shows one card (`ReviewTask` in `web/app/tasks.jsx`): the branch, who built it and when, what the
build was asked for, the host check, and one row of controls: **Accept build**, **Return** and **View the diff**.
**Return** opens a one-line note to send with it (Escape closes it); **View the diff** opens the [diff view](#diff-view)
in the card. A packet whose branch has moved past the submitted commit offers no buttons: the store
refuses the decision, so the UI does not pretend otherwise.

## Diff view

A thread's Diff tab, a PR's **Diff** and a build review's **View the diff** share one view (`web/app/diff-review.tsx`),
which draws each file with the highlighter the tool calls use (`PatchBody` in `web/app/tool-diff.jsx`).

- The header gives the file count and the lines added and removed.
- More than one file adds a jump list with each file's counts: a sticky rail when the view is at least 640 px wide, a
  closed **Jump to file** panel when it is narrower. The view measures its own width, so the thread's side panel gets the
  panel on a desktop too. Picking a file opens its card and scrolls to it.
- Up to 8 files start open. Lines show side by side when the file column is at least 768 px wide.
- A binary file says "Binary file changed." An empty, renamed or mode-only file says which it is.
- A file with more than 400 changed lines starts folded. A thread diff and a build review offer **Show anyway**. A PR's
  server answer leaves those lines out (`DIFF_FOLD_LINES` in `lib/pr-flow.ts`), so the card links to the pull request.

`lib/diff-files.ts` splits git's diff text into files for all three.

### One turn of a session

**Changes from** in the Diff tab picks the whole branch (the default) or one turn of the open session, listed newest
first by start time and prompt.

- A turn's diff compares two git trees of the worktree: one taken when the prompt reached the agent, one when the turn
  ended. The runner takes them for its own sessions; the hooks take them on UserPromptSubmit and Stop for terminal
  sessions (`lib/turn-snapshots.ts`), only in worktrees of the project's registered checkout. A scratch index builds
  each tree, so the checkout's index, branch and refs stay as they are.
- Untracked, non-ignored files are included. What a turn adds goes to a git object directory of its own,
  `<stateDir>/<project>/turns/<address>/<store>/`, readable by the owner only, with the repository's objects as its
  alternate: nothing enters the repository. It is deleted with the turn's record, or when it is two weeks old.
- All snapshots on the host together stay under 1 GiB: the oldest finished turns lose theirs first, a turn still open
  never does. A turn's end adds to a running total (`<stateDir>/turn-snapshots.json`) and counts everything only when
  that is over the limit or an hour old; the runner's sweep counts too. A turn's start checks nothing.
- The diff holds every change in the folder during the turn, whoever made it, and the tab says so.
- `<stateDir>/<project>/turns/<address>.json` keeps the last 50 turns of a session, with the first 120 characters of
  each prompt, readable by the owner only.
- A turn with no recorded start or end shows no diff. The tab gives the reason and offers the whole branch. The newest
  turn, while it has no end, compares its start with the worktree as it is now.
- The tab warns when the diff may hold other work: the branch was rebased or merged during the turn, or switched to
  another commit (read from the worktree's reflog; plain and amended commits, and a new branch at the same commit, do not count), another session worked in the same folder, or the
  turn ran in another folder. It also says when untracked files over 512 KiB, or changes inside submodules and nested
  repositories, were left out.
- A worktree with more than 1,000 untracked files, or with more than 32 MiB of changed and untracked files together
  (untracked ones over 512 KiB aside), a repository with no commits and a full disk leave the turn unrecorded; the tab says why.
- A runner-owned session shows as running while a turn's start is recorded. Stop or Close then ends the recording and cuts
  the turn, which goes unrecorded; a steer waits for the turn to be sent.
- A send, or the resume before it, can outlast the runner's 5 s wait. Stop and Close are then remembered and cut the turn
  as soon as its run begins, and a steer queues behind the turn.
- A snapshot that was deleted, or whose repository has dropped commits it was built on, reads as no longer available.

### Notes on lines

The operator writes notes on the Diff tab's lines and sends them all to the session as one message
(`web/app/diff-notes.tsx`, `web/lib/diff-notes.ts`).

- Click or tap a line number, or drag over several, to pick lines. **Add a note** under each file opens the same form
  for a keyboard or a thumb, and its line fields set the range. Ctrl+Enter or Cmd+Enter saves.
- The notes and an unsaved draft stay in this browser's `localStorage`, one entry per project, thread and session,
  until they are sent or removed. Another browser does not see them.
- A note keeps the text of its lines and up to two neighbours each way. When the diff no longer shows that text at those
  line numbers, the note is marked and leaves the diff, and the tray shows the code it was about. Its anchor never moves.
- The message gives each note its `path:line` or `path:start-end`, the quoted code (8 lines at most), and says when the
  lines have changed since. Its first line says that the quoted lines are code, not instructions.
- Notes leave the tray only after the server takes the message, and cannot be edited while it is sent. `/api/send` has no
  idempotency key, so after a failed send the tray says that the message may have arrived.
- It goes through `POST /api/send` with `literal: true`, which reaches the target session alone: an `@agent` or `#task`
  starts, wakes and redirects nothing, in the quoted code and in the note's own text alike.

### Review comments

A thread's PR tab lists the unresolved review comments of the thread's open pull requests under the PR list
(`web/app/pr-comments.tsx`): file and lines, author, whether the author can write to the repo, and the text.

- Pick comments, add a note if you want, and press **Send**. Nothing is picked or sent on its own. The message goes to the
  session you are reading, through `POST /api/pr-comments`.
- The browser sends only comment ids. The server reads the comments again and writes the message, and refuses a comment
  that was edited, resolved or deleted since you read it.
- Each comment is quoted with `>`, under a line that calls it untrusted review text and not your instructions. Your note is
  the only text outside the quotes. Tags in a comment or the note start nothing.
- Comments you sent say when. The record is `pr-comments-sent.json` in the project's state folder, so it outlives a reload.
  A comment edited after you sent it counts as new.
- Temmo reads GitHub through `gh` when the tab opens and on **Refresh**, never on a timer. A rate limit or an unreachable
  GitHub is named, and the last read stays on screen.
- One read covers 50 review threads of 30 comments. Past that, the tab says there are more. Conversation comments and
  review summaries are not listed, because GitHub has no resolved state for them. Hosted mode refuses the feature.

## Slash commands and context

A composer message is a command for the open session only when its first word is a known command (`compact`, `model`, `clear`), one of the session's own commands, or a name the picker inserted; `/home/x is broken` is chat. Typing `/` opens the command list; Tab inserts the highlighted entry, and a name no known command matches is offered as a passthrough entry. Enter sends the whole message; Escape closes the list. Each entry shows its support for the session's harness: `partial` and `unverified` entries run and carry a badge, and `unsupported` entries are disabled with the reason in their tooltip.

A Claude session that temmo started also runs its own commands: `/usage`, `/context`, and every skill or plugin command such as `/temmo:land`. The picker lists them after temmo's (`commands` action, runner `GET …/commands`). The runner sends one as the whole message, so a command queued behind a turn runs in a turn of its own, in the order it was sent. It refuses a name the session does not list, and `/clear`, which would move the conversation to a new session id. A Claude session started in a terminal still receives `/name` as text.

After a command name and a space, the list shows the values the argument being typed takes on the session's harness, filtered by prefix (`web/lib/slash-commands.js` `matchArgs`); Enter or Tab inserts the highlighted value, and picking the last argument closes the list so the next Enter sends. `/permission` lists the harness's runner modes, `auto-afk`, and the Claude names that map onto them; `/mode` lists the runner modes the harness's `PERMISSION_TABLE` entry has (Claude also lists its own names `default`, `acceptEdits` and `bypassPermissions`); `/team-permission` lists the project's `team.dot` teams, then the Claude permission values; `/model` lists the harness's models from the `models` action (Claude's are `lib/models.ts` `CLAUDE_MODELS`). A command the harness does not support keeps its disabled row and lists no values. `web/lib/permission-modes.js` mirrors the value lists from `lib/harness.ts` and `runner/contract.ts`, and `test/slash-args.test.mjs` fails when they drift.

The draft clears only when the session ran the command (`succeeded`) or the compaction was `requested`; any other result keeps the draft. The project chat never runs commands.

`/compact` takes no instructions: each harness here either has no verified channel for them, or its request body is unchecked, so `/compact <text>` is refused with the reason.

| Command | Claude Code | Codex | OpenCode 2 | Cursor |
|---|---|---|---|---|
| `/compact` | `partial`: a runner-owned session compacts in place with `/compact` on its live query; a terminal session uses the Agent SDK when saved, otherwise the urgent request | `partial`: a runner-owned session compacts in place with `thread/compact/start`; a terminal session compacts when its thread is loaded and idle in the app-server daemon | `supported`: `POST /api/session/:sessionID/compact` | `unsupported`: the session menu's Compact sends a terminal session a request instead; on a runner-owned session it is disabled and shows the reason |
| `/model <model>` | `partial`: a runner-owned session switches through runner `setModel` (SDK `Query.setModel`); takes a bare name (`sonnet`, `claude-sonnet-5-5`) or `anthropic/<model>`. A terminal session refuses: start it from temmo to switch models | `unsupported`: `turn/start` sets the model per turn, not on a thread | `unverified`: `POST /api/session/:sessionID/model`, body `{providerID, modelID}` not checked against a live service | `partial`: a runner-owned session switches over ACP (`session/set_config_option`, else `session/set_model`); not run against a live cursor-agent |
| `/clear` | `unsupported`: no documented clear over the socket | `unsupported`: `thread/start` makes a new thread id | `unsupported`: `POST /api/session` creates another session | `unsupported` |
| any other `/name` | `unsupported`: the socket wraps each message in a `<cross-session-message>` envelope, so the name reaches Claude as text. Verified in the binary: `isSlashCommand` tests the raw value for a leading `/` | `unsupported`: no app-server method runs a slash command | `unverified`: `POST /api/session/:sessionID/command`, body `{command, arguments}` not checked | `unsupported` |

The table is the source in `web/lib/slash-commands.js`. Sources: the Claude binary (`claude`, resolved with `readlink -f`), `codex app-server generate-json-schema`, the OpenCode 2.2.5 binary's operation list (`session.command`, `session.compact`, `session.switchModel`), and `cursor-agent --help`.

The session header shows **Context** with the tokens in the session's last usage report (sources as in the table above); on a phone and in a narrow column it is in the **…** menu. A percentage appears only where the window is known. Codex reports its own, from `info.model_context_window` in the rollout's `token_count` event (also `ThreadTokenUsage.modelContextWindow` in the app-server schema). At 80% the meter turns amber ("near full"); at 95% red ("full"). Claude, Cursor and OpenCode report no window, so theirs comes from the [model window table](#model-windows); a model missing from it shows tokens only. Home session cards show the same meter once a token count is recorded: on the metadata line, or under **Show session details** on a compact card.

<a id="model-windows"></a>**Model windows** live in `lib/model-windows.ts`, checked on 2026-12-23. A model with no published window stays out of the table.

| Harness | Window by model | Source |
| --- | --- | --- |
| Claude | 1,000,000: Fable 5, 5.1, 5.2; Opus 4.7, 4.8, 5, 5.5, 5.6; Sonnet 5, 5.5, 5.6; Haiku 5.5. 200,000: Opus 4.1, 4.5, 4.6; Sonnet 4.5, 4.6; Haiku 4.5. A `[1m]` suffix raises Opus 4.6 and Sonnet 4.6 to 1,000,000 | [Claude Code: extended context](https://code.claude.com/docs/en/model-config#extended-context), [Claude models overview](https://platform.claude.com/docs/en/models/overview) |
| Cursor | 200,000: Composer 2.5; Sonnet 5, 5.5; Gemini 4 Carbon. 256,000: Grok 4.5, 4.6, 4.7. 272,000: GPT-6 Sol, 6.1 Sol, 6.2 Sol, 6.3 Astra. 300,000: Fable 5, 5.1, 5.2; Opus 4.8, 5, 5.5, 5.6; Sonnet 5.6; Haiku 5.5; Muse Ember 1.1 | "Context window" on each model's page under `https://docs.grok.com/build/agents-window/models/`, for example [Grok 4.7](https://docs.grok.com/build/agents-window/models/grok-4-7) |
| OpenCode | the `opencode/` free models and the `github-copilot/` models, each listed in the file | `limit.context` in OpenCode's catalog, [models.dev/api.json](https://models.dev/api.json) |

The table holds each model's default window, and three settings change the real one without telling temmo:

- Cursor's Max Mode raises it. It is [available only on legacy request-based plans](https://docs.grok.com/build/agents-window/models-and-pricing). temmo reads a `-max` suffix as an effort level, not as Max Mode: levels differ by model, and [Opus 5.6](https://docs.grok.com/build/agents-window/models/claude-opus-5-6) lists `low`, `medium`, `high`, `xhigh` and `max`. Once a session holds more tokens than its listed window, the meter drops the percentage and shows tokens only; below that point the percentage reads high.
- `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` lowers Claude's 1,000,000 models to 200,000, so the percentage reads low.

<a id="compaction-limit"></a>**Compaction limit.** With auto-compact on and an auto-compact window set, a Claude session's limit is the smaller of that window and the model's, and the sheet names both: "120k of 250k before it compacts", "The model's own maximum is 1M". `lib/claude-settings.ts` finds the window as Claude Code does ([precedence](https://code.claude.com/docs/en/settings.md#settings-precedence), [window](https://code.claude.com/docs/en/model-config.md#set-the-auto-compact-window)): `CLAUDE_CODE_AUTO_COMPACT_WINDOW` first (a settings file's `env` over the session's own), then the first of the managed files, `.claude/settings.local.json` at the main checkout's root, `.claude/settings.json` in the session's folder and the user's `settings.json` that sets `modelSettings.<model>.autoCompactWindow` or `autoCompactWindow`. `autoCompactEnabled: false`, `DISABLE_AUTO_COMPACT=1` or `DISABLE_COMPACT=1` leaves the model's window. A sandboxed session has only temmo's settings and its checkout's shared file. temmo cannot see `--autocompact`, `--settings` or server-managed settings. Claude Code compacts a little before the limit (400,000 compacts at about 367,000). With nothing set it compacts its native 1,000,000 models near 400,000 too, yet the meter then shows 1M and peaks near 37% ([compaction near 400K](https://code.claude.com/docs/en/model-config.md#compaction-near-400k-on-a-1m-model)).

A bare alias (`opus`, `auto`) names no fixed model and shows tokens only.

The same panel lists:

- **Files in context**: the instruction files Claude loaded, from its `InstructionsLoaded` hook (`file_path`, `memory_type` User, Project, Local or Managed, `load_reason` session_start, nested_traversal, path_glob_match, include or compact). Codex and the other harnesses record none. A `compact` load drops the earlier `nested_traversal` and `path_glob_match` entries, since compaction removes on-demand files from the context; this takes effect only when a compact load arrives, so a compaction that reloads no file leaves the list unchanged.
- **Files read**: paths of `Read` (or `read_file`) tool calls in the activity loaded for the session, with a count each, most recent first. Only this session's rows in the loaded activity count. The section appears once that activity has loaded; before then it is hidden.

The tokens and files live in the session's `.context.json` state file beside its other state. Alerts above 200,000 tokens are unchanged.

## Tailscale

`temmo phone` does it in one step: it checks tailscale is installed and signed in, serves the UI port privately (never funnel), stores the tailnet HTTPS origin as `uiOrigin` in `~/.config/temmo/defaults.json` (never in a unit file), prints the address, and prints — never runs — the `systemctl --user restart temmo-ui` that makes the UI read it. It asks y/N before it takes the file's lock (`--yes` skips), then re-reads the serve status under the lock and stops when the plan changed while you decided. Under the lock, before it calls tailscale, it refuses when defaults.json is not a JSON object — otherwise the write would be refused only after the serve entry was already added, leaving an entry `--off` never removes — and if the write still fails after this run added the serve entry, it removes that entry again and says so. Beside `uiOrigin` it keeps a `"phone"` record — `{"phone": {"origin": …, "serveAdded": true|false}}` — where `serveAdded` stays true on a re-run only when the entry in use is this machine's own `<host>:443` entry and the old record carries the same origin; a reused address is never claimed. The command finds every `/` proxy to the UI port in the serve status, in the machine's Web and in each Service, on any port: the machine's own `<host>:443` entry wins, else the first UI entry anywhere is reused as the origin — even when `<host>:443` belongs to another app, because a Service has its own host name. Only when the UI is served nowhere are the machine's own `<host>:443` and top-level TCP 443 refusals; a UI entry in AllowFunnel on any port refuses too, since the app would be public, and nothing is stored. `temmo phone --status` shows the address, the serve state (a reused address counts as served) and whether funnel is on; it exits 0 only when the UI is served and both the local UI and the stored https address answer — with one exception: tailscale shows a Service's name only to devices the policy lets reach it, so when the entry in use is a Service whose name this machine cannot look up (ENOTFOUND or EAI_AGAIN), the origin is reported as "cannot be checked from this machine" and does not fail the exit; a failed lookup of this machine's own name is still a failure. `--off` removes the serve entry only when that record says temmo added it and this machine's own 443 still holds exactly that entry — a reused address or other apps' Services leave every entry alone — and removes the stored origin only when the phone record exists; a `TEMMO_UI_ORIGIN` in the environment still applies afterwards. `temmo setup` runs the same flow on a terminal, then restarts the UI itself and adds a QR code of the address (no token in it). Without a terminal it prints the short form:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8795
```

To serve the UI as a named Tailscale Service instead, define a Service named `temmo-ui` for TCP 443, then advertise the local listener:

```sh
tailscale serve --service=svc:temmo-ui --https=443 http://127.0.0.1:8795
```

Approve the host and grant the intended clients access in the Tailscale admin console. The UI reads `TEMMO_UI_ORIGIN` when set, else the `uiOrigin` `temmo phone` stores; a hand-rolled serve needs one of them set in the UI service environment.

## Push notifications

The UI server sends a Web Push notification, even with every tab closed, for actions the operator must take:

| Event | Title | Important |
|---|---|---|
| Permission approval | `Approve <tool> · <peer#session>`, body is the command or path summary | yes |
| Choice card (`AskUserQuestion`) | `Choose · <peer#session>`, body is the first question | yes |
| Prompt open in a terminal when you [turn away](afk.md#detection) | as the two rows above when the phone can answer it, else `Waits in the terminal · <peer#session>` | yes |
| `ask_question` | `Question · …` or `Important question · …`, body is the question | when the agent set `important` |
| Direct message to the operator | `Message · <peer#session>` | no |

Progress, activity, and status send nothing. The server keeps every project's broadcast and inbox topics open from startup (`web/instrumentation.js`) and notifies an item once: only while it is still pending and less than 15 minutes old (a prompt open in a terminal at any age), with sent IDs remembered for 24 hours across restarts. Important notifications replace the earlier one for the same item with a new alert (`renotify`) and stay on screen until dismissed. Tapping a notification focuses or opens the UI at that session's thread.

**Allow or deny from the notification.** A shell command that the notification shows whole and that nothing marks as risky gets **Allow once** and **Deny**. The sender decides, because only it holds the full input (`lib/approval-glance.ts`): one line, at most 200 characters, no invisible characters, no field besides the description and timeout, and no match on a list of commands that delete, publish, escalate, reach another machine, write a file, expand a variable or read a secret. It puts `glance: true` on the approval, and the UI server checks the shown command against the same rules. The list cannot name every harmful command; read the line before you allow it. Every other request (an edit, a permission-mode switch, a signed card, a choice, a question, a terminal prompt, or one from a session running older code) shows no buttons: tap it and answer in the thread.

The service worker (`web/public/sw.js`) posts the card's own one-time answer, `POST /api/approve` with `{project, id, decision}`, under the page's sign-in, and grants nothing for the session or project. The notification reads **Sending…** at once, then **Allowed** or **Denied**; **Already answered or expired** when the server had settled the request; **Refused** for any other refusal, such as an expired sign-in; **Not sent** when no answer came within 20 seconds. Tapping any of them opens the thread. After **Not sent**, check the thread: the answer may have arrived although its response did not. The Android app and browsers without notification actions show no buttons. A web page cannot ask for the phone's unlock, so whoever holds the phone may be able to press **Allow once** on the lock screen; hide sensitive notifications there in the phone's settings.

**Tell me when this finishes.** A thread's `...` menu offers **Tell me when this finishes** while the thread works. Inside a thread, its chat and its agents' chats show the same choice as **Tell me when done** on the composer's destination line while the thread works; on a phone a draft shortens it to its bell. Pressing it fills the bell and reads **Will tell you** at once; **You'll get a notification when this finishes** follows when the server has stored it. If permission is refused or the save fails, the button goes back and one line says why. Pressing it again, or the menu's **Stop waiting for this**, stops it. The server (`web/server/thread-watch.ts`, every 10 seconds) sends one push when no session in the thread works, holds for AFK or has a background job: the thread title and **Finished**, **Failed** or **Asks you a question**. A session counts as working for 60 seconds after its last activity, so a pause between turns sends nothing. Tapping the push opens the thread, and the request clears even when no device took the push. When the question that stopped the thread already pushed, the request clears without a second push. Project and alert-level mutes do not apply.

Requests live in `$TEMMO_STATE_DIR/thread-watch.json` (mode 0600) and survive a restart. One whose thread or sessions the project no longer lists ends after 7 days. Asking requests notification permission first; a refusal says so in one line and stores nothing. An idle thread offers neither. The route needs the same sign-in as the rest of the UI, and hosted deployments refuse it.

Enable it in an Android browser (the [Android app](android.md) has its own steps):

1. Open the Tailscale HTTPS URL (`TEMMO_UI_ORIGIN`) in Chrome or Firefox. Push needs HTTPS; a plain `http://` tailnet address does not work.
2. Open **Settings**, **Notifications**, then **Turn on**, and allow notifications when the browser asks. The browser asks only after this tap.
3. Tap **Send test** in the same place. From 768 px up, the bell in the header offers both too.

Settings and the bell show **off**, **on**, **blocked by browser** (re-allow in the site settings), or **unsupported**. On iPhone and iPad, Safari delivers Web Push only to a Home Screen app: share, **Add to Home Screen**, open Temmo from there, then turn notifications on. The web manifest (`/manifest.webmanifest`, standalone display) provides this; its only icon is `icon.svg`, so iOS may show a generic Home Screen icon.

State lives under `$TEMMO_STATE_DIR/push/` (default `~/.local/state/temmo/push/`), each file mode 0600: `vapid.json` (the VAPID key pair, generated on first use), `subscriptions.json` (one entry per browser; removed when the push service answers 404 or 410, or when notifications are turned off), and `sent.json` (recent item IDs). Delete `vapid.json` to rotate keys; browsers then need to turn notifications on again. The VAPID subject is `TEMMO_UI_ORIGIN`.

Privacy: the server encrypts each payload end to end for the subscribed browser (RFC 8291, `aes128gcm`) and sends it through the browser vendor's free push service, Google FCM for Chrome and Mozilla autopush for Firefox. The vendor sees the ciphertext, its size, the delivery time, and the endpoint, not the contents. A payload holds the harness, session address, project, and a summary clipped to 200 characters (tool and command, or the question text), never file contents.

## Sidebar, projects, and notifications

With **All projects** selected, the thread list shows threads first (**Waiting on you**, **Unread**, **Working**, **AFK hold**, **Recent**), each with its project's name, then **Projects**; see [Threads](threads.md#every-project). **N unread** beside the Threads heading shows only the unread threads; tap it again for all.

A working thread shows how long its turn has run, timed from the turn's first prompt (`turnStartAt` in the snapshot). A harness that reports no prompt falls back to its oldest open tool call. A thread's diff panel adds untracked, non-ignored files as new files, at most 200 files of up to 512 KiB each, and leaves the git index untouched.

A thread row shows **N working**: its sessions and their spawned children with a live turn, by the rule the project's running count uses, plus each running subagent (`workingCount` in `web/lib/session-state.js`). An idle session counts for nothing, and a subagent run gone quiet stays in the tree as idle and uncounted.

A session row shows **N running** when it has running subagents, and the session header shows the same count. A subagent that resumes after its stop counts as running again on its next row.

The session view's **Working now** line names each agent running now: the session with an open tool call (`harness#label (session)`) and each running subagent (`<kind> subagent in <address>`). The activity data carries no model name, so the line shows no `:model`. Timeline groups and texts show the address of the agent that produced them.

**Project actions**, the last of the project's entries, holds **Request an outcome**, **Close project** and **Delete project**. **Close project** hides the project from the sidebar and Home; **Settings > Closed projects** lists them with **Reopen**. A closed project is a `"closed": true` flag on its `projects.json` entry. **Delete project** asks first and removes the entry only; repo files, worktrees and bus history stay. The UI hides a deleted project until it restarts. Projects found by auto-join have no entry, so they cannot be closed or deleted here.

**Settings > Scheduled jobs** lists the runner's schedules read-only: name, interval, command, last run, next run; tap a job for its recent runs. With no runner socket it says the runner is offline.

A reply shows the replied message as a quote above its body (sender and the first 80 characters); tap it to scroll to the original. The composer shows the same quote with a × to cancel. A plain @mention shows no quote.

Notifications carry a link: the `click` field, built from `TEMMO_UI_URL` (`lib/deep-link.ts`). Without that variable no link is sent. An agent's reply opens its session thread; questions, approvals and broadcasts open the project chat.

**Phone alerts** (**Settings > Notifications**, and the header's bell from 768 px up) chooses which notifications buzz: **All**, **Questions and direct replies**, **Questions only**, or **None**. The level is stored in `alerts.json` in the config directory, so hooks, the runner and the UI read the same setting. It applies only on the host where it was set: the file is local and is not published over the bus, so a level set on one machine does not change alerts from sessions on another. A message the level silences still arrives; its priority is 1 (listed, no sound) and its Web Push is not sent. Questions cover `ask_question`, terminal question mirrors and approvals; direct replies are agent replies to the operator.

## Look and feel

The UI uses [shadcn/ui](https://ui.shadcn.com/docs) components with Tailwind CSS v4, and [assistant-ui](https://www.assistant-ui.com) (`@assistant-ui/react`, `@assistant-ui/react-markdown`) for the chat thread: an external-store runtime in `web/components/chat/thread.jsx` feeds the feed's thread entries (chat messages interleaved with activity rows), and bubbles render through `MessagePrimitive` with assistant-ui's maintained markdown text primitive. The prompt-kit `prompt-input` is gone; the composer is a plain form. The prompt-kit scroll wrappers (`chat-container`, `scroll-button`) remain for the feed's scroll container, and `message.jsx` keeps only `MessageContent`, the bubble the cards and activity rows render outside a chat message. `web/app/shadcn.css` vendors the shadcn style's Tailwind variants. Code is highlighted with [shiki](https://shiki.style/guide/regex-engines#javascript-regexp-engine) through `CodeBlockCode`: fenced blocks in chat Markdown, tool inputs (a shell command as bash, other input as JSON), and tool results whose language is clear (a diff, shell output, a read file by extension, JSON). Shiki loads on first use with its JavaScript regex engine, which needs no `'wasm-unsafe-eval'` in the CSP, and fetches each of its 12 languages (js, ts, jsx, tsx, json, bash, python, diff, markdown, yaml, css, html) on demand. Light and dark colours follow the theme. Only expanded blocks are highlighted, and blocks over 20 KB stay plain text. The theme defaults to dark; the header toggle switches to light or the system setting.

**Color.** Each token has one meaning; add none for a new state.

| Token | Use |
|---|---|
| `--primary` | Amber: what waits on the operator, and a screen's main action. |
| `--selected` | Indigo: the chosen tab, row, option or switch, through the `picked` utility (`web/app/globals.css`), and your own messages. A menu row under the pointer or the arrow keys uses `accent`. |
| `--ring` | The focus ring. |
| `--live` | Work in progress: the Working chip, running tools and subagents, a building task. A finished turn or task is `muted-foreground`. |
| `--destructive` | Errors, failures and blocked tasks. |
| `--claude`, `--codex`, `--cursor`, `--opencode`, `--agent` | Which agent, never a state. |

A session's state chip (`StateChip` in `web/app/home.jsx`): **waiting** primary, **failed** destructive, **working** live, **AFK hold** secondary, **idle** muted, **offline** dashed.

**Type.** 30 px for a page's title, 18 px bold for a section heading, 16 px semibold for a card's title, 14 px for a list row and its text. A phone shows a project's name as the title at 18 to 20 px, and at 14 to 16 px when it is longer than 20 characters.

**Lists.** Rows are divided by lines. A card marks only something that waits on the operator or is being worked on, and no card sits inside another.

**Elevation** has three tiers. Flat (border, no fill, no shadow): rows inside a card or a turn, and banners. `shadow-surface`: cards on the page and incoming bubbles. `shadow-raised`: the composer, menus, popovers, sheets and the pull-to-refresh pill.

**Turn spine.** In a chat, one agent's consecutive activity rows share a 2px rail in the harness tint (`Spine` in `web/app/activity.jsx`). At that width the Codex tint reads as grey, so the row's header also carries the harness glyph. Rows nested in a tool group or subagent run have no rail of their own. A turn names its agent once, by short id with the time, and ends at the final reply, a message from someone else, a card or a marker row (`markTurns` in `web/lib/chat-turns.js`).

**Tool rows.** One tool use is one flat row: icon, tool, argument, and +/- counts for an edit. A finished command shows its last output line under it. More than three uses in a row fold into one **Ran N tools** row. Your own message is **You** and its time above a bubble at the right edge; an address shows only for another recipient.

## Project views

The sidebar (**Projects and threads**, `web/app/thread-sidebar.tsx`) lists projects on Home and a project's threads once
one is picked. On a computer it sits left of the main column; on a phone it fills the screen, and **Threads** in the
project's menu above the bottom bar opens it. A picked project adds **New thread in <project>** at the top of its thread
list, a 44 px tap target on a phone.

From a project page load, Tab reaches **New thread** in 9 stops on a computer (wordmark, project switcher, Decisions, the
project's three pages, the tasks strip and its one task, New thread) and 3 on a phone (Back, project name, New thread); Enter or Space opens the prompt with focus in it. Every stop shows a 2 px ring
in the focus colour (`--ring`). When a phone swaps the thread list and the chat, focus moves to the first
control of the screen now shown. `test/keyboard-new-chat-browser.test.mjs` checks both widths and the project
switcher's keyboard behaviour.

The sidebar's footer **Settings** button opens the Settings page, and the project's own entries sit in its project switcher (see [Settings](#settings)). The Menu button is gone. Where each old entry went: Decisions stays a tab and a sidebar button, Recent progress is a tab on Home, Open a repo is on the Projects page and under Home's project list on a computer, and Tasks, PRs and, on a phone, Factory are the project's pages.

**Project info** shows the project's id, clone path, `origin` remote (without user info, query or fragment; hidden when it holds whitespace or an `@` that cannot be removed safely) and default branch (`origin/HEAD` as the clone records it), and edits its **display name**. The name is a label shown on this sheet only: Home, headers, notifications, topics, paths and commands keep the id. Whoever can use the UI's other operator controls can edit it. It is one line of plain text, at most 60 characters, with control and bidirectional characters removed; an empty name resets to the id. Names live in `<state dir>/project-names.json` (mode 600), keyed by id; a missing or damaged file means every project shows its id. Hosted mode shows the id only and refuses the edit. Server: `web/server/project-info.ts` and `GET`/`POST /api/project-info`; browser: `web/app/project-info.tsx`.

**Recent progress** (`#progress`) lists the newest 50 milestone posts across projects (`send_to_all progress=true`, marked `progress` on the envelope; older `to=all` fyi notes count too), each with its project, a link to its thread or session, and its age. Its home stream adds `progress=1`, so only this view pays for the scan (`progressPosts` in `web/server/ui.ts`).

Each view is its own hash (`level=project|tasks|patterns`), so Back,
Forward and a reload land on the same view. `projectViewCounts` in `web/lib/selection.js` computes the badge counts.

## Project navigation deploy smoke

`node tools/smoke-ui.mjs --project-nav` runs steps 1 and 3 against a fixture.

1. At a 390 × 844 phone viewport, open a project from **Threads**. Confirm **New thread** measures at least 44 CSS pixels tall. Open the project's **More** row on Home or Projects and pick **Teams**, **All sessions** and **Project chat** in turn; the project's **Tasks** stays a tab. Confirm each opens in the same project and the page never scrolls sideways.
2. Type a draft in Chat and pick a status filter in Tasks. Switch to Teams, then return to Chat and Tasks to confirm both values are restored.
3. Repeat on desktop with the sidebar visible. Open a task detail or a pattern from its view, reload, then use browser Back and Forward. Confirm the project and view match the URL.
4. Open Home and a session. Confirm Home still lists projects and the session still offers its timeline and subagent views.
5. Switch between a project chat and a session timeline twice. The second switch to each shows its rows and cards without a "Loading…" pause, and new messages that arrived while away appear once the stream reconnects.
