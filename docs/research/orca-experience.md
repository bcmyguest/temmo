# An Orca-like experience for temmo

Status: research, December 20, 2026. Nothing large is built from this page yet. It maps what Orca does that temmo does not, proposes three directions that differ in structure, recommends one, and sets the design dials for it. The operator picks before any redesign starts.

## What the operator asked for

Five requests, in their words: the commands Cursor runs are hard to see; permissions cannot be set to run everything; a new chat cannot switch projects; switching projects and seeing running agents feels janky; and "use research to build an Orca-like experience, use DeepSeek agents through Cursor".

The first two are fixed in the same branch as this page (see "Already fixed" below). This page is about the third, fourth and fifth: how a project is chosen and how running work is seen.

## Method and limits

This page was written from the code in this checkout, not from a live Orca install. The one external fact it relies on is the line in [rebrand](rebrand.md) that describes Orca as an "Agent Development Environment": worktrees, terminals, a browser and a CLI in one desktop app, bring your own subscription. Star counts, screenshots and interaction detail from Orca were not reachable from this sandbox, so nothing below claims to reproduce a specific Orca screen. What it reproduces is the job Orca does for an operator with many agents: see every worktree and every agent at once, and act on one without losing the others.

## What Orca does that temmo does not

| Capability | Orca | temmo today | File that would own a change |
|---|---|---|---|
| Many worktrees in one window | Side-by-side worktrees, one per agent | One screen at a time; a phone cannot show two | `web/app/chat-console.jsx` (the main/aside split) |
| Every agent's state at a glance | A fleet list with each agent's status | Home lists sessions grouped Waiting/AFK/Working/Inactive | `web/app/home.jsx`, `web/lib/session-state.js` |
| Switch project in one tap | Project and worktree live in one rail | The switcher is a menu in the sidebar header, and a switch leaves the screen you were on | `web/app/thread-sidebar.tsx` `ProjectSwitcher` |
| Start work in another project | Any worktree is one click from the same window | The composer starts in the current project only | `web/app/new-session.jsx` (fixed in this branch) |
| Running count per project | Visible beside each project | The snapshot already carries `projectCounts`, and no screen read it before this branch | `web/server/ui.ts:1669`, `web/lib/project-rows.js` |
| Which branch and commit each agent is on | `orca worktree list --json` gives each worktree's branch and head | Each session card shows its branch and short head sha, read from the checkout's git files when the snapshot is built (`lib/git-checkout.ts`, cached 5 s per cwd, no git spawn) | `web/app/checkout-line.tsx`, `web/server/ui.ts` `agents()` |
| A terminal beside the chat | A real terminal pane | The panel shows diff, PR, activity, tasks, raw; no terminal | `web/app/session-panel.jsx`, `docs/run-in-terminal.md` |
| A browser pane | A browser beside the chat | None | not applicable on a phone |

Two rows are deliberately not matched. A phone has no room for a terminal and a browser beside a chat, and a remote-controlled browser is a security surface temmo does not need: agents already run in a sandbox and screenshots arrive as images.

## Already fixed in this branch

These are the operator's first two complaints, and they are not design questions, so they are done rather than proposed.

- **Cursor's commands are visible.** A runner-owned Cursor session reads tool calls from ACP. cursor-agent opens a call with `rawInput: {}` and sends the real command in a later `tool_call_update`; the adapter used to drop that update, so every row read `Terminal {}`. The row now waits for the input, a shell call's `{exitCode, stdout, stderr}` renders as text, and the approval card names the command. Measured against cursor-agent 2026.12.15 (`test/cursor-tool-visibility.test.mjs`).
- **Run everything is reachable.** Cursor gains Smart Auto (`auto`, `--auto-review`), the middle mode it lacked, and its `full-access` (`--force`) now runs on the host with `TEMMO_ALLOW_HOST_AGENT=1` instead of only inside OpenShell, which is the same allowance every other harness already had. The start picker shows Cursor's own names (`Smart Auto`, `Run everything`), and `web/lib/permission-modes.js` mirrors the adapter's mode list (`test/cursor-permission-modes.test.mjs`).

## Three directions

Each direction is a different structure, not a different paint. Costs are file counts from this checkout, not estimates of effort in hours.

### A. A project rail

The idea: the sidebar's project menu becomes a permanent rail, one row per project, each with its live counts and its waiting count; picking a row switches the chat and the thread list together, and the new-chat composer opens on that row's project.

- Screens changed: `web/app/thread-sidebar.tsx` (the rail replaces the menu, about 40 lines), `web/app/chat-console.jsx` (the composer reads the rail's project).
- Cost: one component and its browser test; the counts already exist (`projectCounts` in the snapshot, `web/lib/project-rows.js`).
- Gives: switching project is one tap from every screen, and running work per project is visible without opening it. This is the closest structural match to Orca's window: the projects are always there.
- Drops: nothing; the menu's other items move under the rail.
- Risk: on a 390 px phone a rail of rows competes with the thread list for the same width. It has to collapse to the current project plus a chevron below `md`, which is most of the work.

### B. A single fleet view

The idea: one screen that lists every session across every project by state, Waiting first, then Working, then Idle, with the project as a column and one tap to open or answer; the project becomes a filter, not a place you navigate into.

- Screens changed: `web/app/home.jsx` becomes that fleet list (the grouped card list it already renders, with the project column made primary), and `web/lib/session-state.js` gains the cross-project ordering.
- Cost: the ordering helper and a browser test; `home.jsx` already renders exactly these cards, so the work is the grouping and the header, not a new view.
- Gives: the operator's actual question ("what is running right now") is one screen, and a project switch stops being a navigation at all: you answer the thing that is waiting wherever it lives.
- Drops: the per-project thread list as the primary surface. Threads stay reachable from a session, but the project is no longer the place work lives in.
- Risk: it flattens projects that the operator thinks of separately, and a fleet of 40 sessions on a phone is a scroll. The grouping has to keep Working collapsed by default, which the current `home.jsx` already does for inactive sessions.

### C. A split workspace

The idea: on a wide screen a session's chat, its diff and its activity sit side by side, and on a phone the same three are one swipe apart, so reviewing a running agent never leaves its chat.

- Screens changed: `web/app/chat-console.jsx` and `web/app/session-panel.jsx` (the panel already exists as a sheet on a phone and a column on a desktop; this makes the column a swipeable pane and adds a diff-first tab), plus `web/lib/view-memory.js` for the per-session layout.
- Cost: the largest of the three, because it changes the shell every screen renders inside, and its browser tests have to cover both breakpoints.
- Gives: the Orca feel of seeing the work, not just the conversation, without leaving the conversation.
- Drops: nothing, but it also does not fix project switching or the fleet view, which is what the operator complained about.
- Risk: a phone cannot show three panes; this direction mostly pays off on a tablet or a desktop, and the operator steers from a phone.

## Recommendation

**B, with A's rail as its header.** The operator's complaint is "switching projects and seeing running agents is pretty janky", which is one problem: the running work is scattered across project screens, and the switcher is a menu. A fleet view answers "what is running" directly, and a project rail keeps the project reachable as a place. C is the most Orca-like and the least useful here, because its payoff is on a screen size the operator does not steer from.

Ship B in two steps, so the first lands before the second is designed:

1. The project rail (A's component) and the per-project counts, which this branch already prepares with `web/lib/project-rows.js`.
2. The fleet view as Home's default: Waiting, Working, then a collapsed Idle, with the project named on every card.

Two things must not be copied from a desktop IDE:

- **A terminal pane on the phone.** A terminal in a 390 px pane is a read-only log with a keyboard fight; the activity view already shows every command and its output, which is what the operator needs from a phone.
- **A worktree per pane.** Orca's window is a worktree manager because a desktop has a filesystem in front of it. temmo's unit is the session, which already carries its worktree, its branch and its PR; showing worktrees as objects would duplicate the session card.

## Design Read

Reading this as: a fleet view for one operator steering several agents from a phone, in temmo's existing quiet surface language (cards on a neutral ground, one primary accent for what waits on you), dial **ENERGY 1 / RHYTHM 2 / MOTION 1**.

- ENERGY 1: the screen is a list an operator scans in a glance, not a page that announces itself. No new color, no new shadow, no hero.
- RHYTHM 2: the state groups are the rhythm (Waiting, Working, Idle), so sections vary by what they hold rather than by decoration.
- MOTION 1: a running turn's spinner is the only motion, as today (`web/app/home.jsx` uses one `LoaderCircle` per working card).

Why these: the operator reads this screen while walking, so a focal point is the one card that waits on them; whitespace separates the state groups; the accent is `bg-primary`, already the color of "waiting on you" everywhere in the app, so a new accent would be a second vocabulary for the same fact. There is no identity motif to add: the app already has one, the harness mark beside every session.

## Open questions for the operator

1. On Home, should a project with nothing running be shown at all, or only in the rail?
2. Should the fleet view be Home's default, or a tab beside the current Home?

Nothing large is built until these are answered and the direction is picked.
