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
  U->>G: listen on the tailnet address, one port per preview
  P->>U: GET /api/preview/<id>
  U-->>P: 303 to the gateway with a one-use ticket, or "This preview closed"
  P->>G: ticket, exchanged for the preview's cookie
  P->>G: request with that cookie
  G->>D: proxied HTTP and WebSocket
```

**Tailnet.** The temmo UI stays on loopback behind `tailscale serve`. A preview reuses the same tailnet without a serve rule: the UI server binds a socket to the address of the `tailscale0` interface. It runs no `tailscale` command and changes no network setting. With no such address the open is refused; there is no fallback to another interface.

**Origin.** The link is `http://100.x.y.z:<random port>`. The UI's origin is a `ts.net` name, so scheme, host and port all differ, and a preview shares neither storage, API access nor cookies with it. WireGuard encrypts the traffic; the browser still treats the page as plain HTTP, so features that need a secure context (service workers, camera, clipboard) do not work.

**Lifetime.** The gateway lives only in the UI server's memory. A preview closes on the first of: the operator's **Close**, one hour, the session going offline, the process its session was recorded with ending, the port changing owner, the project closing, the setting turning off, or a UI restart. The record of a closed preview keeps the reason, and both the thread row and the old link show it for a day. A sandbox preview also closes when its `openshell` forward exits.

**Runner restart.** A preview pins the process its session was recorded with. In a sandbox a runner-owned session records the runner's process, so a runner restart closes its preview.

## Port ownership

| Place | Rule |
|---|---|
| Host | Every listener on the port must belong to a child process whose nearest registered session ancestor is the proposing session. The harness process itself is refused. `/proc` gives the socket, its process and its parents. |
| OpenShell sandbox | The port must listen inside the sandbox computed from the session's own record. `openshell forward service` carries it to a loopback port. Checked when the preview opens. |

Refused: ports below 1024, temmo's UI and bus, Postgres, the sandboxed OpenCode server (4096), a listener on an address other than loopback or the wildcard, and any port whose owner cannot be read or is shared by several sessions. A host session the runner owns is refused until its harness records its own process. A dev server that detached from its session (`setsid`, `nohup … &` in a shell that exits) has no session ancestor and is refused.

## Threat model

| Threat | Control |
|---|---|
| An agent opens a port without the operator | The MCP tool only posts a card. Only the UI server's authenticated action route opens a gateway; a forged `reply <id> allow` on the bus does nothing. |
| The card changes after the operator reads it | The UI builds the card text from the port and reason. Two cards under one id are refused, a card expires after 15 minutes, and an exclusive file create lets it open once. |
| An agent names another session's port | Ownership is checked against the session named on the card, at open and again on every new request to a host port when the listening socket has changed. |
| The port is reused by another program | Same check: a changed socket is verified again, and a foreign owner closes the preview. |
| Exposure on a public or LAN interface | The bind address must be in `100.64.0.0/10` on an interface named `tailscale*`. The gateway also drops peers outside that range, because Linux accepts packets for any local address on any interface. |
| Another tailnet device finds the port | Each tap on the link mints a 256-bit ticket that works once within a minute and buys a separate `HttpOnly` cookie. Without that cookie the gateway answers 403 and never contacts the dev server. |
| A previewed page attacks temmo | It has another origin; temmo's cookies are `__Host-` cookies on another host; every temmo `POST` requires temmo's own origin; temmo sends `frame-ancestors 'none'`. |
| Another site or preview drives this one | The gateway requires its exact `Host` (DNS rebinding) and refuses a foreign `Origin`. It strips every preview's cookie before proxying. |
| A preview left open | Memory-only gateways, the lifetime rules above, and a check every 3 seconds. On start the UI server closes records whose server is gone. |

## Limits

- Without [GitHub sign-in](github-sign-in.md), any client that reaches the UI can press **Open preview** or follow a link, as with [Run in terminal](run-in-terminal.md#limits).
- An unsandboxed agent runs as the operator's user: it can already bind the tailnet address itself, or edit `defaults.json`. These controls bind agents that use temmo's tools and sandboxed agents.
- Browsers share cookies across ports of one host, so two previews open at once can read each other's non-`HttpOnly` application cookies, and their dev servers receive them.
- Sender names on the bus are claimed. A sandboxed agent can propose a port of another session, but the card names that session and the port must be that session's own.
- Sessions of one project share a sandbox per harness, so any of them can propose a port another one opened there.
- A preview shows whatever the dev server serves, including a page dressed as temmo. Check the address before typing a secret.

## Code and tests

`lib/previews.ts` holds the ownership rules and the proposal, `lib/surfaces/preview-ops.ts` the `propose_preview` tool, `web/server/previews.ts` the lifetime, `web/server/preview-gateway.ts` the proxy and `web/app/previews.tsx` the UI. `test/previews.test.mjs` and `test/preview-ui.test.mjs` cover them on loopback with a fake `openshell`; `test/previews-browser.test.mjs` runs the whole flow in Chromium.

The tests stand in for these, which only a live check proves: a phone reaching a random port on this machine's tailnet address (tailnet policy and the host firewall both apply), a real `openshell` forward, and the installed app opening the plain-HTTP link in the browser.
