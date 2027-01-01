# Quick start

Requirements: Node 24+, Docker for the local Postgres, and at least one harness (an agent CLI Temmo runs) on `PATH` (`claude` for Claude Code, `codex` for Codex, `cursor-agent` for Cursor, shown as Grok in the app, or `opencode` for OpenCode).

```sh
npx @temmo/cli@latest setup
```

Setup first lists everything that is missing on the machine. It then starts Postgres, installs Temmo, and asks two questions on your terminal:

1. **Install OpenShell now?** [OpenShell](https://docs.nvidia.com/openshell/latest/about/installation) is the sandbox for sessions you start from the phone. Setup shows the command: NVIDIA's installer, from the address in [NVIDIA's docs](https://docs.nvidia.com/openshell/latest/about/installation), pinned to one release. On yes it runs there, asks for your admin password, and setup continues.
2. **Serve the UI to your tailnet?** Asked when [Tailscale](https://tailscale.com/download) is signed in. On yes, devices on your tailnet can open the app, and setup prints the address and a QR code.

Enter alone means no. Without a terminal setup asks nothing, installs no sandbox and opens nothing: it prints the commands instead. To keep a script from being asked, run `npx @temmo/cli@latest setup </dev/null`.

To install the sandbox later, rerun setup, or run this and then setup:

```sh
curl -LsSf https://raw.githubusercontent.com/ai-openshell/openshell/main/install.sh | OPENSHELL_VERSION=v0.1.9 sh
```

Without it, builders and agents started by agents do not run, and a session you start runs as you, with your full access. Agents you start in a terminal run as you either way. See [Add a sandbox](#add-a-sandbox).

Pick the agents with `--agent`, for example `npx @temmo/cli@latest setup --agent claude,cursor,opencode`. Setup copies itself to `~/.local/share/temmo/app`, so plugins and the UI keep working after npm clears its cache. From a clone, run `npm ci && node scripts/temmo.mjs setup` instead.

If something does not work, run `npx @temmo/cli@latest doctor`: it names the part that fails and the command that fixes it ([Doctor](troubleshooting.md#doctor)).

## What setup does

1. **Starts Postgres** in Docker on `127.0.0.1:5432`, as `temmo postgres up` does, unless it already answers. It starts none when `TEMMO_PG_HOST` or `TEMMO_PG_PORT` names your own server. When another server holds port 5432, setup says so.
2. **Installs the message bus** as the systemd user service `temmo-bus`: `lib/bus.ts` on `127.0.0.1:8794`, backed by Postgres (schema `bus`) with a 7-day retention, deny-all without a token. Without Postgres the bus exits and setup prints the fix. Setup writes a token to `~/.config/temmo/bus-token` (mode 0600). Without systemd, setup prints how to run `scripts/temmo-bus.mjs` by hand.
3. **Writes `~/.config/temmo/defaults.json`** with `url`, `tokenFile`, and `peers` (the harnesses found on `PATH`). Every git repo then joins under its folder name; an empty `.temmo-off` file in a repo root keeps that repo out. See [Configuration](configuration.md#auto-join-every-repo-defaultsjson).
4. **Installs the plugin for each harness on `PATH`, or each one named with `--agent`:**

   | Harness | What setup runs | Then |
   |---|---|---|
   | Claude Code | `claude plugin marketplace add <checkout>`, `claude plugin install temmo@temmo` | |
   | Codex | `codex plugin marketplace add https://github.com/bcmyguest/temmo`, `codex plugin add temmo@temmo` | restart Codex and trust the hooks in `/hooks` |
   | Cursor (shown as Grok) | the [Cursor installer](install.md#cursor) with `--copy` | restart running Cursor sessions |
   | OpenCode | the [OpenCode installer](install.md#opencode) | restart OpenCode |

5. **Installs the session runner** as the systemd user service `temmo-runner`. It starts and holds the sessions you start from the phone, and gets the `PATH` of the shell you run setup in, so it finds the same agents.
6. **Installs the UI** as the systemd user service `temmo-ui` on `http://127.0.0.1:8795`. It builds `web/` first when no build exists.
7. **Installs the `temmo` command** in `~/.local/bin`; it runs the installed app. Setup keeps any other `temmo` it finds there or on `PATH`. If that folder is not on your `PATH`, setup says so; type `npx @temmo/cli@latest` instead of `temmo` until it is. A clone gets no command.
8. **Checks [OpenShell](#add-a-sandbox)** and says `sandbox: ready`, or prints the command that brings its gateway back. When it is missing, setup asks to install it, and never installs it without a yes.
9. **Turns on phone access** after a yes ([Phone access](#phone-access)), not with `--no-ui`. When Tailscale is not ready, it prints the one next step; without a terminal, the steps by hand.
10. **Prints a summary**: what works now, what does not, and the next step.

Setup says `running` only after the service itself answers, and waits up to a minute for that. It keeps a service file you already have. Without systemd it prints the command that runs each part by hand. With systemd and lingering off, it prints a note that the services stop when you log out, and the `loginctl enable-linger` command that keeps them running.

Reruns skip finished steps: an existing `defaults.json` with `url` and `tokenFile` keeps that bus, and setup only checks that it answers.

To upgrade, run `npx @temmo/cli@latest setup`. Setup replaces the copy in `~/.local/share/temmo/app`, keeps your settings and service files, and restarts the services that run from that copy. While a session is mid-turn it leaves the bus and the runner on the old version; run setup again when it ends.

| Flag | Effect |
|---|---|
| `--agent a,b` | Install only these agents: `claude`, `codex`, `cursor`, `opencode` (default: every one on `PATH`) |
| `--port N` | Publish the bus on `127.0.0.1:N` instead of 8794 |
| `--no-ui` | Install no UI service; an upgrade still updates one you have |
| `--no-runner` | Skip the runner; most sessions then cannot start from the phone |

## Uninstall

```sh
npx @temmo/cli@latest uninstall
```

It lists what setup installed and removes it after a yes: the user services with their `.service.d` folders, the plugin in each agent, the Postgres container, the app in `~/.local/share/temmo`, the `temmo` command, and the Tailscale address if `temmo phone` added it. Without a terminal it only prints the list; `--yes` removes without asking.

It keeps your data and never touches a repo, worktree, branch or sandbox. It lists each thing it keeps with the command that deletes it: Postgres data, settings and tokens, session records, task lists, git worktrees and branches, and Docker images. For OpenShell it links [NVIDIA's removal steps](https://docs.nvidia.com/openshell/latest/about/installation).

It refuses while a turn or a builder runs (`--force` overrides this), and where the services run a git checkout (`--checkout` overrides this and leaves the checkout).

## Add a sandbox

| After setup | A session you start from the phone |
|---|---|
| No OpenShell | Runs in the project folder or a new git worktree, as you, once you choose **Run on this machine, no sandbox** ([When there is no sandbox](phone-ui.md#when-there-is-no-sandbox)) |
| [OpenShell](https://docs.nvidia.com/openshell/latest/about/installation), in a git repo | Runs in an OpenShell sandbox unless you pick another place |
| OpenShell, but its gateway does not answer | Asks as with no OpenShell, and shows the command that fixes it. Once the gateway answers, starts run in the sandbox again |
| `--no-runner` | Most starts fail with "The session runner is unavailable". Claude Code with code mode off, Codex with code mode on, and any Ask or Plan start do run once you choose **Run on this machine, no sandbox** |

The install command at the top of this page is NVIDIA's installer, pinned to 0.1.9, the release Temmo is tested with.

Each agent uses the login it has on this machine; see [what each harness needs](phone-ui.md#what-each-harness-needs-in-the-runners-sandbox). Agents you start in a terminal still run as you, outside the sandbox.

Agents started by agents, and [builders](builders.md), run only in OpenShell.

A sandbox is a Docker container by default. On Linux with `/dev/kvm` you can run each one as an OpenShell microVM with its own kernel instead. That needs a separate driver download and a second gateway, which setup does not install: [VM sandboxes](vm-sandbox.md).

## Your own ntfy server

The bus speaks the ntfy wire subset, so an operator-run ntfy server still carries messages. [Threads](threads.md) need the bus: ntfy has no `/threads` routes, so the UI shows no thread list. Write
`~/.config/temmo/defaults.json` by hand before you run setup; setup then uses that server and skips
the bus install:

```json
{ "url": "https://ntfy.example.ts.net", "tokenFile": "/home/you/.config/temmo/ntfy-token", "peers": "claude,codex,cursor,opencode" }
```

Keep the server private: authenticated, with deny-all default access. See [Security model](security.md).

## Phone access

Setup turns this on after a yes and restarts the app. The QR code holds only the `https` address, never a token: the app has no login of its own, so any device on your tailnet can open it, unless you add [GitHub sign-in](github-sign-in.md).

`temmo phone` does the same later: it checks tailscale is installed and signed in, serves the UI port privately (step 2), stores the `https` origin in `~/.config/temmo/defaults.json` (no unit file edited) and prints the restart command. `temmo phone --yes` asks nothing, for scripts, and `temmo phone --off` undoes it. By hand:

1. Install [Tailscale](https://tailscale.com/download) on this machine and your phone, both signed in to one tailnet.
2. `tailscale serve --bg --https=443 http://127.0.0.1:8795`
3. Set `TEMMO_UI_ORIGIN` to the printed `https` URL in `~/.config/systemd/user/temmo-ui.service`, then run `systemctl --user restart temmo-ui`.
4. Open that URL on your phone and add it to the home screen.

Next: [Phone UI](phone-ui.md), [Threads](threads.md), [AFK mode](afk.md), [push notifications](phone-ui.md#push-notifications).
