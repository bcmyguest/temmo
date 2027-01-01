# Temmo

**Ship all night with the safe agent factory.**

A team of coding agents, sandboxed on your own machine, turns your backlog into pull requests.

The team is the factory: some agents plan, some build, some review. Agents started by agents, and builders (one agent working alone on one task), run only in a sandbox, [NVIDIA OpenShell](https://docs.nvidia.com/openshell/latest/about/installation). Setup offers to install it; without it they do not run. Only a session you start yourself can run outside the sandbox, as you. Each sandbox is a Docker container, or a [microVM](vm-sandbox.md) if you turn that on.

Temmo carries messages, start/stop status, approvals, and activity between Claude Code, Codex, Cursor (shown as Grok), and OpenCode 2 sessions and your phone, over a **private, local message bus**. Messages stay on your machine and your tailnet. Three things go further: agents send prompts and code to their model provider, push notifications go encrypted through a [push service](phone-ui.md#push-notifications), and Temmo uses GitHub for pull requests.

<p align="center">
<img src="demo.gif" alt="Temmo demo on a phone" width="390" />
</p>

The peer hooks and MCP server need only Node 24+ (builtin `fetch`). The operator UI uses Next.js with shadcn/ui, Tailwind CSS, and prompt-kit. Remote Claude compaction uses the Claude Agent SDK.

**Learn more**

| | |
| --- | --- |
| [Quick start](quick-start.md) | One command: the bus, every harness plugin, the phone UI |
| [Install](install.md) | Per-harness install by hand |
| [Configuration](configuration.md) | `defaults.json` auto-join, `projects.json`, environment variables |
| [Phone UI](phone-ui.md) | Home, chat, activity, starting sessions, Tailscale, push |
| [Auto-deploy on a busy runner](deploy-drain.md) | How auto-deploy defers, drains turns and restarts, and what it logs |
| [AFK mode](afk.md) | Progress posts, phone questions, Stop-hook waits |
| [Approvals and questions](approvals.md) | Permission prompts and questions answered from the phone |
| [Run in terminal](run-in-terminal.md) | An agent proposes a script; the operator reads it and clicks Run on the phone (off by default) |
| [Dev server previews](previews.md) | An agent proposes a port it serves; the operator opens it on the phone over the tailnet (off by default) |
| [VM sandboxes](vm-sandbox.md) | Run each sandbox as a microVM with its own kernel, on a second OpenShell gateway (off by default) |
| [Sandbox change proposals](sandbox-proposals.md) | An agent proposes egress hosts and copied tools; the operator approves on the phone or in the terminal, and the shared config re-applies to every live sandbox |
| [Messaging](messaging.md) | CLI and MCP tools, Stop continuation, receipts |
| [Threads](threads.md) | The operator's conversation, worktree and sessions as one durable object on the Postgres bus |
| [Tasks](tasks.md) | Project task store, `temmo task`, status board and dependency graph |
| [PM mission file](mission.md) | `MISSION.md`: the mission, goals and rules the PM owns, and the review each run ends with |
| [Builders](builders.md) | `temmo builder start`: one builder per task, each in its own OpenShell sandbox |
| [Code mode](code-mode.md) | Native code mode for started sessions, and `run_code`: one program in an OpenShell sandbox over the temmo tools |
| [Harness improvement](harness-improvement.md) | Reflect at every session end and feed learned lessons into future starts, borrowing from google-research/harness2 |
| [Activity](activity.md) | What hooks publish, per harness |
| [Android app](android.md) | Install, connect to your server, notifications, build and release |
| [GitHub sign-in](github-sign-in.md) | Optional OAuth sign-in for the UI |
| [Security model](security.md) | What is sent and what is trusted |
| [Troubleshooting](troubleshooting.md) | Known limits and fixes |
| [Development](development.md) | Tests, CI, releases, the demo |
| [Verification](verification.md) | Model-based tests, TLA+ specs, `npm run tlc`, the bugs they found |

## How the parts fit together

This is Temmo with the runner and OpenShell added. [More diagrams](architecture-diagrams.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="architecture-dark.png">
    <img src="architecture-light.png" alt="The parts of Temmo and how they connect. Your phone or browser reaches the web server over Tailscale. The web server uses the message bus and the runner. The runner starts agents in OpenShell sandboxes and pushes to GitHub. The bus and the runner save to Postgres." width="760">
  </picture>
</p>

## What it does

| Event | Claude Code | Codex | Cursor | OpenCode 2 ([plugin](install.md#opencode)) | Action |
|---|---|---|---|---|---|
| Session start | yes | yes | yes | first `prompt` hook of a session | Publish `start` status. Fetch the current AFK mode. Inject the mode, reply instructions, and new inbox messages. |
| Prompt submit | yes | yes | not registered | session `prompt` hook (context appended to the prompt text) | Read inbox (throttled). Inject new messages and a changed AFK mode. |
| After tool use | yes | not registered | yes | tool `execute.after` (context appended to the tool result) | Sample current context (Claude, OpenCode). Read inbox (throttled). Inject new messages and a changed AFK mode. |
| Top-level stop | yes | yes | yes | session `experimental.idle` hook; a continuation is a `session.synthetic` input | Sample current context. Read inbox. If messages wait, keep the agent going with them (see [Stop continuation](messaging.md#stop-continuation)). In AFK mode, wait for operator messages first when the agent asked with `ask_question` or `wait_for_operator`. Otherwise publish `stop` status. |
| Before compaction | activity only (`PreCompact`, async) | activity only (`PreCompact`) | yes | activity only (`session.compaction.started` event) | Publish a `compact` activity row (Cursor also samples `context_tokens`). Output `{}`. |
| Permission prompt (see [Approvals](approvals.md#phone-approvals)) | `PermissionRequest` (also `AskUserQuestion`) | `PermissionRequest` | not registered (see [Approvals](approvals.md#unverified)) | permission `evaluate` hook, `ask` decisions only | In AFK mode `on` or `quiet`, ask the operator's phone and wait up to `TEMMO_APPROVAL_S`; otherwise, or without an answer, no decision. |
| Activity (see [Activity](activity.md)) | `PreToolUse`, `PostToolUseFailure`, `MessageDisplay`, `Notification`, `SubagentStart`, `SubagentStop`, `StopFailure` (async), `SessionEnd` | `PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `SessionEnd` | `beforeSubmitPrompt`, `afterAgentResponse`, `postToolUseFailure`, `sessionEnd` | tool `execute.before`, failed `execute.after`, events `session.text.ended`, `session.deleted`; child sessions as subagents | Publish activity only and output the neutral answer (`{}`; Cursor `beforeSubmitPrompt` gets `{"continue":true}`). Every hook above also publishes its activity. |

- **Hooks run only on hook events.** The hooks above run when the host fires them; in AFK mode `on`, the Stop hook keeps the agent listening for up to 10 minutes after it finishes. Idle Claude, Codex and OpenCode sessions get direct messages pushed by the runner (or the UI dispatcher when the runner is down), and Claude's `asyncRewake` waiter wakes an idle Claude session. A Grok Stop hook waits up to 600 s for the next message; Cursor hears messages at its next hook. See [Waking idle sessions](messaging.md#waking-idle-sessions).
- **Fail open.** A timeout, outage, bad config, or malformed input prints `{}` and exits 0. The session continues unchanged.
- **Activity-only registrations never deliver messages.** Cursor `beforeSubmitPrompt` and Codex `PostToolUse` run with `--activity`: they publish activity and inject nothing, because their context-injection output is unverified for this plugin.
