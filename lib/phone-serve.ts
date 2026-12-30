/** The `tailscale serve` side of `temmo phone` (docs/phone-ui.md#tailscale): the argv the command runs, the
 * reading of `tailscale status` and `tailscale serve status`, and the reading of the serve status that keeps the
 * command from replacing an entry that belongs to something else. Serve stays private to the tailnet; funnel
 * (public exposure) is never used, and a UI entry in funnel refuses the command.
 *
 * The serve status is read in the real tailscale 1.106.6 format: top-level Web and per-Service Web maps keyed
 * "host:port", each entry holding Handlers keyed by the request path ("/" is the root); a handler holds Proxy,
 * Text or a file Path. A Service has its own host name, so its port 443 is a different address from this
 * machine's port 443. Funnel lives in the top-level AllowFunnel map, also keyed "host:port".
 */
import type { Run } from "./setup-services.ts";

/** One serve entry that proxies the UI port: where it hangs, what it proxies, and whose address it is. */
export type ServeEntry = {
  /** The "host:port" key the serve document uses. */
  hostPort: string;
  /** The host of that key, lowercased. */
  host: string;
  /** The port of that key; 443 when the key carries none. */
  port: number;
  /** The proxy target, e.g. http://127.0.0.1:8795. */
  proxy: string;
  /** "machine" for a top-level Web entry, "service" for one inside a Service — a Service is a different address. */
  scope: "machine" | "service";
  /** The Service name when the entry lives under Services. */
  service?: string;
};

/**
 * What `planServe` decided: whether this machine's own 443 entry is temmo's, the entry in use (null when the
 * command must create one), that entry again when it is reused from a Service or another port, every UI entry
 * found, the public ones among them, and every reason to refuse.
 */
export type ServePlan = {
  ours: boolean;
  entry: ServeEntry | null;
  reused: ServeEntry | null;
  uiEntries: ServeEntry[];
  publicEntries: ServeEntry[];
  blockers: string[];
};

/** The local target temmo serves: the UI port on loopback. An entry is temmo's when its Proxy is exactly this. */
export const uiProxy = (port: number): string => `http://127.0.0.1:${port}`;

/** The port `temmo phone` serves on when it has to create an entry. */
const SERVE_HTTPS_PORT = 443;

/** The host a "host:port" serve key names, lowercased. */
function keyHost(hostPort: string): string {
  const colon = hostPort.lastIndexOf(":");
  return (colon < 0 ? hostPort : hostPort.slice(0, colon)).toLowerCase();
}

/** The port a "host:port" serve key names; 443 when the key carries none, the way serve reads it. */
function keyPort(hostPort: string): number {
  const colon = hostPort.lastIndexOf(":");
  return colon < 0 ? SERVE_HTTPS_PORT : Number(hostPort.slice(colon + 1));
}

/** The value at hand when it is a plain object, else {}; null, junk and arrays all read as {}. */
function objectAt(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Every "/" proxy to the UI port, in the top-level Web and in each Service, on any port (review rule 1). A
 * Service entry carries its own host name, so it is a different address from this machine's; the scope says
 * which of the two an entry is. Entries come back top-level first, then Services in document order.
 */
function collectUiEntries(doc: Record<string, unknown>, port: number): ServeEntry[] {
  const target = uiProxy(port);
  const found: ServeEntry[] = [];
  const scan = (web: unknown, scope: "machine" | "service", service?: string): void => {
    for (const [hostPort, value] of Object.entries(objectAt(web))) {
      const handler = objectAt(objectAt(objectAt(value).Handlers)["/"]);
      const proxy = typeof handler.Proxy === "string" ? handler.Proxy.replace(/\/+$/, "") : "";
      if (proxy !== target) continue;
      found.push({ hostPort, host: keyHost(hostPort), port: keyPort(hostPort), proxy: target, scope, service });
    }
  };
  scan(doc.Web, "machine");
  for (const [name, svc] of Object.entries(objectAt(doc.Services))) scan(objectAt(svc).Web, "service", name);
  return found;
}

/**
 * Reads a `tailscale serve status --json` document against the UI port and the machine's host name (Self.DNSName
 * without the trailing dot), in the review's order:
 *
 * 1. Find every "/" proxy to the UI port, in Web and in each Service, on any port.
 * 2. SAFETY: a UI entry in AllowFunnel on any port makes the app public — a blocker, and nothing is stored.
 * 3. This machine's own <host>:443 when it is exactly our proxy; else any Service or other-port entry that
 *    already serves the UI is reused as the origin, even when <host>:443 belongs to another app.
 * 4. Only when the UI is served nowhere, this machine's own <host>:443 and the top-level TCP 443 are the things
 *    in the way — never a Service, never another machine port, never a foreign app's funnel entry.
 */
export function planServe(document: unknown, port: number, host: string): ServePlan {
  const doc = objectAt(document);
  const machine = host.replace(/\.$/, "").toLowerCase();
  const uiEntries = collectUiEntries(doc, port);
  const allow = objectAt(doc.AllowFunnel);
  const publicEntries = uiEntries.filter((entry) => allow[entry.hostPort] === true);
  const blockers: string[] = [];
  if (publicEntries.length) {
    blockers.push(`the app is public: ${publicEntries.map((entry) => entry.hostPort).join(", ")} is in AllowFunnel (funnel); temmo phone serves privately only, turn funnel off first`);
  }
  // Rule 3: the machine's own 443 entry first; else the first UI entry anywhere is reused as the origin.
  const own = machine ? uiEntries.find((entry) => entry.scope === "machine" && entry.host === machine && entry.port === SERVE_HTTPS_PORT) : undefined;
  const entry = own ?? uiEntries[0] ?? null;
  const reused = own || !entry ? null : entry;
  // Rule 4: only when the UI is served nowhere, look at what is in the way on this machine's own 443.
  if (!entry && machine) {
    const own443 = objectAt(objectAt(objectAt(doc.Web)[`${machine}:${SERVE_HTTPS_PORT}`]).Handlers);
    for (const [requestPath, handler] of Object.entries(own443)) {
      const rec = objectAt(handler);
      const proxy = typeof rec.Proxy === "string" ? rec.Proxy.replace(/\/+$/, "") : "";
      if (proxy) {
        blockers.push(`${machine}:${SERVE_HTTPS_PORT} ${requestPath} -> ${proxy} is a serve entry that is not temmo's`);
      } else if (requestPath !== "/") {
        blockers.push(`${machine}:${SERVE_HTTPS_PORT} ${requestPath} is a serve path that is not the temmo UI`);
      } else if (typeof rec.Text === "string") {
        blockers.push(`${machine}:${SERVE_HTTPS_PORT} / serves text, not the temmo UI`);
      } else if (typeof rec.Path === "string") {
        blockers.push(`${machine}:${SERVE_HTTPS_PORT} / serves the file ${rec.Path}, not the temmo UI`);
      } else {
        blockers.push(`${machine}:${SERVE_HTTPS_PORT} / is a serve handler temmo does not recognise`);
      }
    }
  }
  const tcp443 = objectAt(objectAt(doc.TCP)[String(SERVE_HTTPS_PORT)]);
  if (!entry && typeof tcp443.TCPForward === "string") blockers.push(`port ${SERVE_HTTPS_PORT} forwards TCP to ${tcp443.TCPForward}, not the temmo UI`);
  return { ours: own !== undefined, entry, reused, uiEntries, publicEntries, blockers };
}

/**
 * The HTTPS origin of a serve entry's "host:port" key: https://host, and https://host:port when the key names
 * another port. A :443 port is left out, the way the review of tailscale 1.106.6 origins reads.
 */
export function originFromKey(hostPort: string): string {
  const colon = hostPort.lastIndexOf(":");
  const host = (colon < 0 ? hostPort : hostPort.slice(0, colon)).toLowerCase();
  const port = colon < 0 ? SERVE_HTTPS_PORT : Number(hostPort.slice(colon + 1));
  return port === SERVE_HTTPS_PORT ? `https://${host}` : `https://${host}:${port}`;
}

/** The "host:port" keys the top-level AllowFunnel map turns on, on any port: everything that is public. */
export function funnelKeys(document: unknown): string[] {
  const allow = objectAt(objectAt(document).AllowFunnel);
  return Object.entries(allow).filter(([, on]) => on === true).map(([hostPort]) => hostPort);
}

/** This machine's MagicDNS host from a `tailscale status --json` document (Self.DNSName), lowercased and without the trailing dot; "" when absent. */
export function tailnetHost(document: unknown): string {
  const name = objectAt(objectAt(document).Self).DNSName;
  return typeof name === "string" && name.length > 0 ? name.replace(/\.$/, "").toLowerCase() : "";
}

/** The tailnet HTTPS origin from a `tailscale status --json` document: the machine's MagicDNS name, or "". */
export function tailnetOrigin(document: unknown): string {
  const host = tailnetHost(document);
  return host ? `https://${host}` : "";
}

/** What `tailscale status --json` says about this machine: connected, the tailnet host and origin, or why not. */
export type TailnetState = { ready: boolean; host: string; origin: string; detail: string };
export function tailscaleState(run: Run, bin: string): TailnetState {
  const status = run(bin, TS_STATUS_ARGV);
  if (status.code !== 0) return { ready: false, host: "", origin: "", detail: status.stderr.trim() || `tailscale ${TS_STATUS_ARGV.join(" ")} exited ${status.code}` };
  let document: unknown;
  try {
    document = JSON.parse(status.stdout);
  } catch {
    return { ready: false, host: "", origin: "", detail: "tailscale status did not return JSON" };
  }
  const top = (document && typeof document === "object" ? document : {}) as Record<string, unknown>;
  if (top.BackendState !== "Running") return { ready: false, host: "", origin: "", detail: `tailscale is not connected (BackendState: ${String(top.BackendState ?? "unknown")})` };
  return { ready: true, host: tailnetHost(document), origin: tailnetOrigin(document), detail: "" };
}

/**
 * The machine's host name for planServe, or "" when `tailscale status` cannot say it: with no host, no entry
 * counts as this machine's own, and --status and --off only leave serve entries alone.
 */
export function tailnetHostOf(run: Run, bin: string): string {
  const status = run(bin, TS_STATUS_ARGV);
  if (status.code !== 0) return "";
  try {
    return tailnetHost(JSON.parse(status.stdout));
  } catch {
    return "";
  }
}

/** The `tailscale serve status --json` document, or the error that stops the command from trusting a change. */
export type ServeStatusRead = { document?: unknown; error?: string };
export function serveStatus(run: Run, bin: string): ServeStatusRead {
  const status = run(bin, TS_SERVE_STATUS_ARGV);
  if (status.code !== 0) return { error: status.stderr.trim() || status.stdout.trim() || `tailscale ${TS_SERVE_STATUS_ARGV.join(" ")} exited ${status.code}` };
  try {
    return { document: JSON.parse(status.stdout) };
  } catch {
    return { error: "tailscale serve status did not return JSON" };
  }
}

/** The tailscale argv `temmo phone` runs; the serve form the repo documents (docs/quick-start.md), never funnel. */
export const TS_STATUS_ARGV = ["status", "--json"];
export const TS_SERVE_STATUS_ARGV = ["serve", "status", "--json"];
export const tsServeArgv = (target: string): string[] => ["serve", "--bg", `--https=${SERVE_HTTPS_PORT}`, target];
// `off` is tailscale serve's target for stopping; the real 1.106.6 stop takes no --bg. The command only runs it
// once the record says temmo added the entry and the serve status still shows it on 443.
export const tsServeOffArgv = (): string[] => ["serve", `--https=${SERVE_HTTPS_PORT}`, "off"];
