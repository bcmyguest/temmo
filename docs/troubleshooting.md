# Troubleshooting

## Setup

| Message | Fix |
|---|---|
| `Missing on this machine: …` | Install what it lists, then rerun setup. On a Node older than 24 setup stops there; otherwise it does the rest. |
| `postgres: another server uses 127.0.0.1:5432` | Temmo's Postgres needs that port. Stop the other server, then rerun setup. |
| `bus: no systemd: run ...` | No systemd user services; run `node scripts/temmo-bus.mjs` in the background, or install systemd. |
| `temmo-bus: no token` | The bus found no token. Set `tokenFile` in `defaults.json`, or `TEMMO_BUS_TOKEN`. |
| `harnesses: none found on PATH` | Put `claude`, `codex`, `cursor-agent`, or `opencode` on `PATH` and rerun, or [install by hand](install.md). |
| `ui: no systemd: run npm run ui in <checkout>` | Start the UI by hand; see [Install](install.md#the-ui-by-hand). |
| `ui: build failed: …` | Setup exits 1 and installs no UI. Run `npm run build` in the checkout, or in `~/.local/share/temmo/app` after `npx`, and read its output. |
| `temmo: … run npx @temmo/cli@… setup to switch to …` | `npm install -g` brings only the package. Run the command shown: it installs that version's dependencies in `~/.local/share/temmo/app` and restarts the services. After an upgrade from 0.99 or older installed with `-g`, run it at once, because those services ran from the folder npm just replaced. |
| `install: npm ci failed: …` | `~/.local/share/temmo/app` still holds the version it had. Fix the cause npm names (network, registry, disk) and rerun setup. |
| `Docker … refuses your user` | Add yourself to the `docker` group and log in again: [Docker's post-install steps](https://docs.docker.com/engine/install/linux-postinstall/). Members of that group can act as root. |
| `command: kept …, which setup did not write` | Another `temmo` is there. Setup leaves it; run Temmo with `npx @temmo/cli@latest`. |
| `codex: installed; restart Codex and trust the hooks in /hooks` | Restart Codex and trust the plugin hooks in `/hooks`. |
| A session says `… is not logged in` | Run the command it shows, then **Try again**; see [When an agent is not logged in](phone-ui.md#when-an-agent-is-not-logged-in). |

To go back to an older version, run its setup through `npx`, for example `npx -p @temmo/cli@0.99.0 temmo setup`. Setup of 0.98.0 and older does not rebuild the UI or restart services; do it by hand:

```sh
npx -p @temmo/cli@0.98.0 temmo setup
(cd ~/.local/share/temmo/app && npm run build)
systemctl --user restart temmo-bus temmo-runner temmo-ui
```

## Doctor

`temmo doctor` (or `npx @temmo/cli@latest doctor`) checks each part of the install and prints one line per part — `ok`, `warn` or `fail` — with the finding and the command that fixes it. `--json` prints the same lines as JSON; the exit code is 1 when any part fails. It is read-only: it changes and starts nothing. Every check has a time limit, and a check that hangs or throws becomes a `fail` line, so the report always prints.

| Line | What it checks |
|---|---|
| `node` | The running Node satisfies `engines.node` from package.json. |
| `config` | `defaults.json` exists and is valid JSON (warn when absent). |
| `projects` | At least one project is recorded (warn when none: a git repo joins once an agent starts in it). |
| `postgres` | Postgres accepts a connection. Fix this one first: the bus and the runner need it. |
| `bus`, `runner`, `ui` | The part answers its health probe. |
| `temmo-bus`, `temmo-ui`, `temmo-runner` | The systemd user unit is active; a part that answers without it says "started by hand" (warn when a unit is installed but not running). |
| `sandbox` | OpenShell is ready, through the same check `temmo setup` runs; warn only, since sessions then run on this machine. With [VM sandboxes](vm-sandbox.md) on, it checks `/dev/kvm` and the VM gateway instead of the Docker one. |
| `git`, `gh`, `agents` | git is required (fail without it); a signed-in `gh` and at least one agent CLI on PATH are optional (warn). An agent that is not signed in warns with its sign-in command; OpenCode and pi cannot be checked. |
| `version` | The running copy matches the app `temmo setup` installed, or is that app. |

## The plugin does nothing

- **Fail open.** A timeout, outage, bad config, or malformed input prints `{}` and exits 0, so a broken setup looks like silence. Run `temmo peers`: invalid values disable the plugin and it prints the reason.
- **Repo opted out.** An empty `.temmo-off` file in the repo root keeps that repo out of auto-join.
- **Codex hooks untrusted.** Check `/hooks` after a restart.
- **Cursor.** Restart Cursor after the installer runs; only `~/.cursor/hooks.json` receives prompt and tool events (see [Install](install.md#cursor)).

CLI exit codes: 0 success, 1 error (for example a peer not in `TEMMO_PEERS`, an empty body, or an outage), 2 disabled.

## Usage-limit cards

| Symptom | Fix |
|---|---|
| No limit card after a session hit its limit. | Detached `codex exec`, `opencode run` and `cursor-agent -p` sessions have no error hook, so they never alert. Owned sessions and Claude sessions do. The Codex, OpenCode and Cursor patterns are UNVERIFIED; see [Usage-limit cards](phone-ui.md#usage-limit-cards). |

## The UI

- **UI broken after moving the checkout.** `next build` records the absolute path of `web/server/ui.ts`; rebuild.
- **The UI refuses to start.** With `github.json` present it needs `TEMMO_UI_ORIGIN`.
- **Posts fail from the phone.** Every `POST /api/*` must come from `TEMMO_UI_ORIGIN`; set it to the HTTPS URL without a trailing slash and restart the service.
- **No push notifications.** Push needs HTTPS. On iPhone and iPad, open Temmo from the Home Screen. See [Push notifications](phone-ui.md#push-notifications).
- **A session looks busy in AFK mode.** It is running its Stop hook; see [Coming back to the terminal](afk.md#coming-back-to-the-terminal).

## HTTP 429 (only with your own ntfy server)

The local bus does not rate-limit. If you point `url` at an ntfy server, it rate-limits per client IP and bills attachment bandwidth; add `127.0.0.1` to `visitor-request-limit-exempt-hosts` there. The client logs `temmo: ntfy HTTP 429 ...` once per process, and the pump skips a 429 topic for the rest of its tick and backs off.

## Known limits

- Peer names are self-asserted. The bus token is the only gate; keep it private.
- A failed send is not retried; only `expect_reply` messages are redelivered. Read receipts are best effort too. An offline peer only gets messages still inside the bus's 7-day retention (`TEMMO_BUS_RETENTION_HOURS`).
- Codex, Cursor, and OpenCode event shapes are not verified against live sessions. `beforeSubmitPrompt` and Codex `PostToolUse` are deliberately not registered.
- Status shows peers that have started or stopped. It is not a presence system.
- An idle Cursor session hears a message only at its next hook; Claude, Codex and OpenCode get direct messages pushed ([Waking idle sessions](messaging.md#waking-idle-sessions)). Broadcasts without an `@mention` wake nobody.
- A mode set more than 12 hours ago is outside the mode read window (`lib/mode.ts`); new sessions then start in `off`.
