---
name: afk
description: Set the Temmo operator AFK mode (on, off, quiet, auto) for every running agent in every project.
argument-hint: on|off|quiet|auto [risky|all|choices]|clear
disable-model-invocation: true
allowed-tools: Bash(node:*)
---

Set the operator AFK mode to `$ARGUMENTS`.

1. Accept only `on`, `off`, `quiet`, `auto` with an optional scope `risky`, `all` or `choices`, `clear`, `away on|quiet|auto [scope]`, or `idle <minutes>` (no argument: show the current mode). Stop and ask for anything else.
2. Run exactly one command: `node "${CLAUDE_PLUGIN_ROOT}/scripts/temmo.mjs" afk $ARGUMENTS`.
   If `${CLAUDE_PLUGIN_ROOT}` was not replaced with a path, run `scripts/temmo afk $ARGUMENTS` from the temmo plugin directory (Cursor: `${CURSOR_PLUGIN_ROOT}`).
3. Report the command's output in one line. Do not message any agent.

Modes: `on` means the operator is away: agents post milestone progress, ask on the phone, and wait at Stop for operator messages.
`off` means the operator is present (the default). `quiet` means only context alerts and blocking questions.
`auto` means the operator is away and hands-off: agents answer their own questions within the scope (`risky`, the default: all but paid, destructive, merge and scope questions; `all`; `choices`: only questions with options).
A mode set this way holds until the operator changes it. `clear` hands it back to detection: present while they type prompts at a terminal, else the `away` mode after `idle` minutes.
