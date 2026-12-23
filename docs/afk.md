# AFK mode

`/afk on|off|quiet|auto` tells every running agent in every project in `projects.json` whether the operator is at the terminal.

| Mode | Progress | Questions | At Stop |
|---|---|---|---|
| `off` (default) | none | as needed | deliver waiting messages, then stop |
| `on` (operator away) | one line per milestone via `send_to_all` with `progress: true` | phone via `ask_question`; `important: true` when blocked | after `ask_question` or `wait_for_operator` in that turn, wait up to `TEMMO_AFK_WAIT_S` (10 min) for operator messages or the answer; otherwise stop at once. Hold an important question until it is answered |
| `quiet` | dropped: `send_to_all` refuses `progress: true` | blocking questions only, `important: true` | hold an important question until it is answered; no idle wait |
| `auto [risky\|all\|choices]` (operator away, hands-off) | as `on` | agents decide routine steps; `ask_question` inside the scope returns `status: "auto"` at once (see [Auto mode](#auto-mode)); the rest go to the phone as in `on` | as `on` for questions that reached the phone; `wait_for_operator` returns at once and records no wait |

The mode comes from the prompts you type in a terminal, or from one you set by hand; see [Detection](#detection).

In mode `on`, `quiet` or `auto`, permission prompts also go to the phone; see [Approvals](approvals.md#phone-approvals). In mode `off`, Claude Code and Codex prompts (`AskUserQuestion` included) show in the UI as cards labelled "Answer in the terminal", while the terminal asks as usual. A one-prompt run (`claude -p`, `codex exec`) has no terminal, so its prompts take phone answers in mode `off` too. Each one still open when you turn away sends one push, and Claude Code's then take a phone answer; see [View-only cards](approvals.md#view-only-cards-afk-off).

**Why `auto-afk` uses `default` permission mode.** Claude Code's `auto` mode lets a classifier deny risky tool calls outright, and the operator cannot approve a denial from the phone. In `default` mode the same call becomes a permission prompt, which temmo sends to the phone as an approval card ([Approvals](approvals.md#phone-approvals)). Claude sessions start in `auto` by default ([`claudePermissionMode`](configuration.md)); set `auto-afk` to start in `default` while AFK is `on`, `quiet` or `auto`, and `inherit` leaves the user's own mode.

## Detection

AFK means away from the terminal, so the only sign of presence is a prompt you type in one. Phone activity, posts in the UI and what you have read never count: answering from the phone must not turn phone answering off.

| Situation | Mode |
|---|---|
| You set a mode by hand | that mode, until you change or clear it |
| Newest terminal prompt is less than the idle period old | `off` (present) |
| Newest terminal prompt is older | your away setting: `on`, `quiet`, or `auto` with its scope |
| No terminal prompt was ever seen | the last mode you set by hand |

- **Defaults:** 10 idle minutes, and mode `on` while away. temmo enters `auto` only if you chose it.
- **Clear a held mode** with **Automatic** in the UI or `temmo afk clear`. `off` set by hand is a hold too, and so is the one `temmo afk park` sets. A mode set before detection existed counts as held, so clear it once to start.
- **Every machine counts.** The newest terminal prompt on any of them wins.
- **A question asked while you are present does not hold its session.** As in mode `off`, the session ends its turn without waiting for the answer. In the same way, becoming present closes open approval cards, and their prompts move to the terminal.

A prompt counts when the UserPromptSubmit hook runs under an interactive Claude Code, Codex, OpenCode or pi process whose input is a terminal that was read in the last 60 seconds, in a project temmo serves (`lib/terminal-prompt.ts`). When in doubt it does not count: a prompt missed leaves you away with your phone answering, while one counted wrongly silences the phone. The check reads `/proc`, so it works on Linux only; elsewhere, set the mode by hand. These do not count:

- wake prompts, messages temmo pushes into a session, and any prompt in a session temmo's runner owns or an agent started;
- headless runs: `claude -p`, `codex exec` and `codex review`, `opencode run`;
- messages from Pulsar and Claude Code channels, and your own words sent through Pulsar;
- any prompt in a pane started with `TEMMO_UNATTENDED=1`. Set it wherever a program types into the terminal: Orca writes to the pane as a keyboard does, so nothing else tells its prompts apart;
- OpenCode sessions served by its background server, which has no terminal;
- Cursor and Grok. With only those in use, set the mode by hand.

**Limits.** Claude Code's hook input does not say whether a prompt came from the keyboard, Remote Control or a schedule, so the 60 seconds decide. A prompt you type into a busy session, and that starts more than 60 seconds later, is missed and leaves you away. A Remote Control or scheduled prompt within 60 seconds of a keypress in the same terminal counts as typed.

## Auto mode

Auto mode keeps agents from blocking on the operator for routine questions. The scope decides which `ask_question` calls answer themselves:

| Scope | Answered by the agent | Sent to the phone |
|---|---|---|
| `risky` (default) | every question without `kind` | a question with `kind`: `paid` (spend), `destructive` (irreversible), `merge` (push to main or merge), `scope` (scope change) |
| `all` | every question | none |
| `choices` | questions with `options` | free-text questions |

An answered question returns `{"status": "auto", "answer": "The operator is in auto mode: choose your recommended option and proceed. Record your choice and why in your task progress."}` with no phone push, no open question and no Stop-hook wait, and no extra model call. The agent's own pick is the answer; the mode note tells it to post that choice and its reason to its task progress. The session also posts a record to the project chat as a `progress`, `fyi` message (no push, no wake), so the phone's Recent progress lists it for review:

```text
Question: Use pnpm or npm?
Options: pnpm | npm
auto: agent's choice
```

The agent sets `kind` itself; the auto mode note tells it to set it honestly. Questions temmo asks for the operator (`/team-permission`) still go to the phone. Every other way an agent questions the operator follows the mode, each with the same `fyi` record and no push:

| Path | Auto mode (any scope) | Scope `all` only |
|---|---|---|
| Native questions: Claude `AskUserQuestion` (PreToolUse and PermissionRequest hooks), runner-owned question cards (Claude, Cursor `AskQuestion`) | denied with the auto answer as the reason; they carry no `kind`, so every scope answers them | |
| `wait_for_answer`, Stop hook | an agent question asked before auto mode began, that the scope answers, closes and returns the auto answer instead of waiting | |
| Permission prompts (Claude and Codex PermissionRequest hooks, runner-owned tool approvals) and `request_approval` | still go to the phone | refused with no card: nothing is ever allowed on the operator's behalf |

The scope travels in the mode record (`"mode":"auto","scope":"risky"`); a missing or unknown scope reads as `risky`. `ask_question`, `wait_for_operator`, `wait_for_answer`, `request_approval`, the approval hooks and the runner read the mode from the bus on each call, so runner-owned sessions (factory PM and lanes included), whose hooks stand down, behave the same. An owned session's SessionStart hook adds the auto mode note, and its UserPromptSubmit hook adds it on the first turn after the mode changes (and says once when auto mode ends).

## Entry points

| Harness | Command | Mechanism |
|---|---|---|
| Shell | `scripts/temmo afk on\|off\|quiet`, `scripts/temmo afk auto [risky\|all\|choices]` (no argument: show the mode); `afk clear`, `afk away on\|quiet\|auto [scope]`, `afk idle <minutes>` set [detection](#detection) | CLI |
| Claude Code | `/afk on` (or `/temmo:afk on`) | Plugin command `commands/afk.md` ([plugin commands](https://code.claude.com/docs/en/plugins-reference#standard-layout)) |
| Cursor | `/afk on` | Plugin command `commands/afk.md` ([commands format](https://cursor.com/docs/reference/plugins)) |
| Codex | `$temmo afk on` | Codex plugins carry skills, MCP servers, apps, and hooks but no commands, so the `temmo` skill covers it ([build plugins](https://developers.openai.com/codex/plugins/build)) |
| OpenCode 2 | ask the agent to set AFK on | the installer adds `skills/` to `opencode.json` `skills`, so the `temmo` skill covers it |
| Phone UI | the AFK control in the thread sidebar's footer, which shows the current state (**Present**, **Away**, **Away, auto risky**), why, and whether you hold it (**Automatic**, **Hold present**, **Hold away**, the away setting and the idle minutes), **Actions** › **/afk** in any chat (**auto** opens its scopes), or `/afk on\|off\|quiet` or `/afk auto [risky\|all\|choices]` typed in any chat | publishes to every project; see [Phone UI](phone-ui.md) |

## How the mode travels

Each project's broadcast topic carries a mode record. The default writer sends:

```json
{"v":1,"kind":"mode","from":"operator","mode":"on","ts":1795243066000}
```

Clearing a hold, changing the away setting and a terminal prompt send the whole record:

```json
{"v":1,"kind":"mode","from":"operator","mode":"on","ts":1795243066000,"clear":true,"away":{"mode":"quiet","idle":10,"ts":1795243070000},"prompt":1795243099000}
```

Each part merges by its own newest time (`mode` by `ts`, `away` by `away.ts`, `prompt` by its value), so records may arrive in any order (`lib/mode-record.ts`). A version without detection reads `mode` and `ts` and ignores the rest. A machine sends a terminal prompt at most once per half idle period (5 minutes by default), untitled and silent, together with the mode held on the bus. Its own state holds every prompt, so sessions on that machine and a UI beside them are exact; other machines may count you away up to half the idle period early, never late.

The highest `ts` wins. With no mode event and no record on the machine, the mode is `off`. Agents never see it as chat. Each session records the mode when it reads its inbox, and its next hook injects a one-time note with the new rules. SessionStart fetches the last 12 hours of the broadcast topic and injects the current mode. A mode set earlier than that comes from the machine's own record. `lib/mode.ts` exports `publishMode(cfgs, mode)`, `currentMode(cfg)`, and `operatorConfigs(env)` for the UI server.

A **failed** read is not `off`, which is a reading the topic itself gives when its cached history holds no envelope. `currentModeKnown(cfg)` returns `null` for a read that failed when neither the session nor the project has a recorded mode, and `lib/approvals.ts` asks the phone rather than publishing a view-only "Answer in the terminal" card on a mode it could not read. Each successful read, and each mode set on this machine, also updates `<state dir>/<project>/operator-mode.json`, so a session whose own read fails (a headless run, a short bus outage) uses the mode this machine read last instead of assuming the operator is present. `temmo afk` with no argument prints `unknown` for that case, never `off`.

The agent asks for the AFK wait: `ask_question` (any question) or the `wait_for_operator` MCP tool records a wait request for the session, and the next Stop waits. The Stop clears the request when it ends or delivers a message or answer, so each wait needs a new request.

An important question survives hook and tool timeouts: the Stop hook waits one 600-second slice for the answer, then continues the agent with an instruction to call `wait_for_answer` once and end its turn, and waits again. That costs one model turn per slice. An AFK wait longer than one slice costs one turn per extra slice; on Claude Code, raise `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` for more than 8 slices in a row.

A prompt the operator types in the session's terminal answers its open questions: the UserPromptSubmit hook closes them, so the Stop hook stops holding for a phone answer (`test/question-terminal-answer.test.mjs`). Wake prompts and temmo's injected text do not count.

## Coming back to the terminal

Type a prompt in any terminal session: unless you hold a mode by hand, AFK goes off everywhere. A held mode stays until you change or clear it. A session in the AFK wait is running its Stop hook, so it looks busy. Either of these ends that session's wait:

- **Esc** interrupts a running Stop hook in Claude Code, Codex, and Cursor.
- **A prompt queued in the waiting session ends its wait at once**, whatever the AFK mode. Claude Code queues a prompt typed, or sent through Remote Control, while the hook runs and records it in the transcript as a `queue-operation` `enqueue` line; Codex appends it to `$CODEX_HOME/history.jsonl` (default `~/.codex`) with the session ID. The Stop hook checks only the lines appended since its wait began, about once a second, and ignores machine text (task notifications, agent hand-backs, `[temmo]`). Both formats are undocumented: a missing or unparsable file means the wait goes on as before. Cursor has no reliable signal and keeps Esc. In OpenCode, a prompt that reaches the session's `prompt` hook during the wait stops the Stop hook process (SIGTERM) and no continuation is added.

For a one-key return, run `temmo afk park` while using the phone. In tmux, open it over the running agent pane with this optional binding in `~/.tmux.conf`:

```tmux
bind-key a display-popup -E -d '#{pane_current_path}' 'temmo afk park'
```

Press the tmux prefix followed by **a** to open the popup. **Space** publishes AFK off across the same projects as `temmo afk off` and closes the popup, returning keyboard input to the pane. That holds you present; run `temmo afk clear` to go back to detection. **Ctrl-C** closes the popup and leaves AFK mode as it was. Set AFK on or quiet separately from the phone or CLI.
