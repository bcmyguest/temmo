# Dev server previews

An agent proposes a port its own process or sandbox listens on. The operator opens it from the phone, and the thread shows an **Open preview** link until the preview closes. Previews are off until the operator turns them on in **Settings**.

## Design

```mermaid
sequenceDiagram
  participant A as Agent
  participant U as UI server (127.0.0.1:8795)
  participant P as Phone
  participant G as Preview gateway (100.x.y.z:random)
  participant D as Dev server (loopback)
  A->>U: propose_preview {port} as an approval card on the bus
  U->>P: card: session, port, reason
  P->>U: Open preview (POST /api/a2ui, the path every card uses)
  U->>U: check setting, session online, port owner
  U->>U: close any other open preview
  U->>G: listen on the tailnet address, one port per preview
  P->>U: GET /api/preview/<id>
  U-->>P: 303 to the gateway with a one-use ticket, or "This preview closed"
  P->>G: ticket, exchanged for the preview's cookie
  P->>G: request with that cookie
  G->>D: proxied HTTP and WebSocket
```

**Tailnet.** The temmo UI stays on loopback behind `tailscale serve`. A preview reuses the same tailnet without a serve rule: the UI server binds a socket to the address of the `tailscale0` interface. It runs no `tailscale` command and changes no network setting. With no such address the open is refused; there is no fallback to another interface.

**Origin.** The link is `http://100.x.y.z:<random port>`. The UI's origin is a `ts.net` name, so scheme, host and port all differ, and a preview shares neither storage, API access nor cookies with it. WireGuard encrypts the traffic; the browser still treats the page as plain HTTP, so features that need a secure context (service workers, camera, clipboard) do not work.

**Lifetime.** The gateway lives only in the UI server's memory. One preview is open at a time across the whole UI. It closes on the first of: the operator's **Close**, another preview opening, one hour, the session going offline, the process its session was recorded with ending, the port changing owner, the project closing, the setting turning off, or a UI restart. The record of a closed preview keeps the reason, and both the thread row and the old link show it for a day. A sandbox preview also closes when its `openshell` forward exits. If the UI server is killed, the next one ends the forward it left, after checking that the recorded pid still has the recorded start time and exact command.

**Switching.** A preview closed by another one opening can come back: the operator switches to it in a comparison's [Try it](threads.md#compare-attempts) tab (`POST /api/preview/<id>`). It opens under the same link through a new gateway, with the checks of the first opening and a new hour, and closes the running one. If it cannot open, the running one stays. A preview that closed for any other reason needs a new card.

**Runner restart.** A preview pins the process its session was recorded with. A runner-owned session records the runner's process, so its preview survives a new turn and a runner restart closes it.

## Port ownership

| Place | Rule |
|---|---|
| Host | Every process holding the listening socket must carry this session's id and no other session's in its environment. With no id, its nearest registered ancestor must be this session's own harness process. The harness process itself is refused. |
| OpenShell sandbox | The port must listen inside the sandbox computed from the session's own record. `openshell forward service` carries it to a loopback port. Checked when the preview opens. |

Each harness puts its session's id in the shells it runs, and temmo's session label is the hash of that id:

| Harness | Variable |
|---|---|
| Claude | `CLAUDE_CODE_SESSION_ID` |
| Codex | `CODEX_THREAD_ID` |
| Cursor | `CURSOR_CONVERSATION_ID`; Grok Build also sets `GROK_SESSION_ID` |
| OpenCode | `OPENCODE_SESSION_ID` |
| Pi | `PI_SESSION_ID` |

The id survives `setsid`, `nohup` and a new harness process per turn, and it separates sessions that share one Codex or OpenCode server. The runner sets nothing. `TEMMO_PARENT` is not used, because a child of another harness inherits its parent's address there. A child agent started from a session's shell adds its own id beside the inherited one; a server it starts then carries two sessions' ids and is refused for both. A detached server with no id is refused.

Also refused: ports below 1024, temmo's UI and bus, Postgres, the OpenCode service and the sandboxed OpenCode server (4096), a listener on an address other than loopback or the wildcard, and any port whose owner cannot be read.

## Threat model

| Threat | Control |
|---|---|
| An agent opens a port without the operator | The MCP tool only posts a card. Only the UI server's authenticated action route opens a gateway; a forged `reply <id> allow` on the bus does nothing. |
| The card changes after the operator reads it | The UI builds the card text from the port and reason. Two cards under one id are refused, a card expires after 15 minutes, and an exclusive file create lets it open once. Only the operator's signed-in, same-origin `POST` opens the same preview again, and only after another one closed it. |
| An agent names another session's port | Ownership is checked against the session named on the card, at open and again on every new request to a host port when the listening socket has changed. |
| The port is reused by another program | Same check: a changed socket is verified again, and a foreign owner closes the preview. |
| Exposure on a public or LAN interface | The bind address must be in `100.64.0.0/10` on an interface named `tailscale*`. The gateway also drops peers outside that range, because Linux accepts packets for any local address on any interface. |
| Another tailnet device finds the port | Each tap on the link mints a 256-bit ticket that works once within a minute and buys a separate `HttpOnly` cookie. Without that cookie the gateway answers 403 and never contacts the dev server. |
| A previewed page attacks temmo | It has another origin; temmo's cookies are `__Host-` cookies on another host; every temmo `POST` requires temmo's own origin; temmo sends `frame-ancestors 'none'`. |
| Another site drives this one | The gateway requires its exact `Host` (DNS rebinding) and refuses a foreign `Origin`. It strips every preview's cookie before proxying and drops any the dev server tries to set. |
| Another preview drives this one | Cookies ignore ports, and a `no-cors` GET carries the cookie with no `Origin`, so the gateway cannot tell it from the operator's own. Opening a preview therefore closes the other one. |
| A preview left open | Memory-only gateways, the lifetime rules above, and a check every 3 seconds. On start the UI server closes records whose server is gone. |

## Limits

- With [GitHub sign-in](github-sign-in.md) off, any local process can turn previews on and tap **Open preview**, so in that mode the setting is no barrier. [Run in terminal](run-in-terminal.md#limits) has the same limit.
- An unsandboxed agent runs as the operator's user: it can already bind the tailnet address itself, or edit `defaults.json`. These controls bind agents that use temmo's tools and sandboxed agents.
- The gateway's cookie is sent to every other HTTP service on this machine's tailnet address, because cookies ignore ports. A service there could replay it while the preview is open.
- A tab left on a closed preview keeps running its script. It can send blind `no-cors` GETs to the preview opened next if it finds the port, and the browser hides the replies except for scripts, styles and images it can embed. Close earlier preview tabs before opening a preview from a different session.
- The peer check accepts all of `100.64.0.0/10`, so it admits every device the tailnet policy lets through, and a carrier-grade NAT peer in that range.
- The listening check inside a sandbox trusts the sandbox, which answers with its own `/proc/net/tcp`. A sandbox port is not checked again after opening.
- A process can put any id in its own environment. That lets a session disown its server or offer it to another session. A session cannot offer a server that lacks its id, with the exception below.
- A long-lived process started from a session's shell, such as a tmux server, passes that session's id to everything it starts later. If session A started the tmux server, A can offer a dev server the operator runs in one of its panes. The operator still has to tap **Open preview**.
- An OpenCode service started from another agent's shell passes that agent's id to every session it serves, so their ports are refused until it restarts.
- Anyone who can post to the bus can block one open by posting a second card with the same id.
- Sender names on the bus are claimed. A sandboxed agent can propose a port of another session, but the card names that session and the port must be that session's own.
- Sessions of one project share a sandbox per harness, so any of them can propose a port another one opened there.
- A preview shows whatever the dev server serves, including a page dressed as temmo. Check the address before typing a secret.

## Before turning this on

The tests run on loopback with a fake `openshell`. Check these on the live machine first; none has been checked yet.

- [ ] Console sign-in ([GitHub sign-in](github-sign-in.md)) is on. With it off, this setting protects nothing.
- [ ] The phone loads a preview through the tailnet address. The tailnet policy and the host firewall both apply to its random port.
- [ ] The installed phone app opens the plain-HTTP link in the browser.
- [ ] A device off the tailnet, or one using the LAN address, gets no connection or a 403.
- [ ] In each harness in use, a phone-started thread offers its own server and is refused another thread's.
- [ ] Opening a second preview closes the first. The first tab no longer loads on reload, and its link in temmo shows the closed page.
- [ ] Hot reload works.
- [ ] A real sandbox preview opens. Its forward ends on **Close**, and also when a killed UI server restarts.
- [ ] A preview closes on **Close**, on session end, after an hour, and when the setting is turned off.

## Code and tests

`lib/previews.ts` holds the ownership rules and the proposal, `lib/surfaces/preview-ops.ts` the `propose_preview` tool, `web/server/previews.ts` the lifetime, `web/server/preview-gateway.ts` the proxy and `web/app/previews.tsx` the UI. `test/previews.test.mjs` and `test/preview-ui.test.mjs` cover them on loopback with a fake `openshell`; `test/preview-switch.test.mjs` covers the switch; `test/previews-browser.test.mjs` runs the whole flow in Chromium.

The ids above were checked against live Claude, OpenCode and Cursor (Grok Build) shells and a local Codex 0.171.0 app-server. Pi's comes from its documentation, and the Cursor CLI's from its source.
