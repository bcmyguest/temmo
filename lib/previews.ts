/**
 * Dev server previews (docs/previews.md): what an agent may propose and which port a session may offer. A proposal is
 * an approval-shaped card on the bus; only the UI server's authenticated route (web/server/previews.ts) opens one.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { fitApprovalEnvelope } from "./approval-card.ts";
import { autoDefaults, broadcastTopic, sessionLabel } from "./config.ts";
import { stripControl } from "./format.ts";
import { publish, type Cfg } from "./messaging.ts";
import { serviceEndpoint } from "./opencode-api.ts";
import { isRunning, parentPid } from "./process.ts";
import { listSessions, readOwned, type Session } from "./sessions/registry.ts";

/** The card's tool name; the UI server intercepts it in its approve route. */
export const PREVIEW_TOOL = "open_preview";
export const PREVIEW_ID = /^[a-f0-9]{12}$/;
export const PREVIEW_REASON_MAX = 200;
export const CARD_TTL_MS = 15 * 60_000;
// The bus, the UI, Postgres, and the OpenCode server inside a sandbox.
const RESERVED = [8794, 8795, 5432, 4096];
const LISTEN = "0A";
// Each harness puts its session's native id in the environment of the shells it runs; temmo's label is the hash of that id.
const SESSION_IDS = new Set(["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "GROK_SESSION_ID", "OPENCODE_SESSION_ID", "PI_SESSION_ID"]);
// /proc/net/tcp{,6} local addresses a gateway can reach over loopback, and the address it connects to.
const REACHABLE = new Map([
  ["0100007F", "127.0.0.1"], ["00000000", "127.0.0.1"], ["0000000000000000FFFF00000100007F", "127.0.0.1"],
  ["00000000000000000000000001000000", "::1"], ["00000000000000000000000000000000", "::1"],
]);

type Env = NodeJS.ProcessEnv;
type Listener = { address: string; inode: string };
type Interfaces = Record<string, { family: string; address: string }[] | undefined>;
export type PortCheck = { host: string; sockets: string; error?: undefined } | { error: string };

/** On only when defaults.json sets "previews": true, which the Settings page writes. */
export function previewsEnabled(env: Env = process.env): boolean {
  return autoDefaults(env)?.previews === true;
}

/** Whether an address is in 100.64.0.0/10, the range Tailscale assigns. */
export function inTailnet(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return isIPv4(address) && a === 100 && b >= 64 && b < 128;
}

/** This machine's tailnet IPv4, read from the tailscale interface; null without one, so nothing is opened. */
export function tailnetAddress(interfaces: Interfaces = networkInterfaces()): string | null {
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!name.startsWith("tailscale")) continue;
    const found = addresses?.find((item) => item.family === "IPv4" && inTailnet(item.address));
    if (found) return found.address;
  }
  return null;
}

/** Ports no session may offer: temmo's bus and UI, the database, and the OpenCode servers. */
export function reservedPorts(env: Env, busUrl?: string): Set<number> {
  const bus = busUrl && URL.canParse(busUrl) ? Number(new URL(busUrl).port) : 0;
  const opencode = serviceEndpoint(env);
  return new Set([...RESERVED, Number(env.TEMMO_UI_PORT), Number(env.TEMMO_PG_PORT), bus, opencode ? Number(new URL(opencode.url).port) : 0].filter(Boolean));
}

/** Why a port may not be offered whoever listens on it, or null. */
export function portProblem(port: unknown, reserved: Set<number>): string | null {
  if (!Number.isInteger(port) || (port as number) > 65535) return "port must be a whole number up to 65535";
  if ((port as number) < 1024) return "ports below 1024 cannot be previewed";
  return reserved.has(port as number) ? `port ${port} is reserved for temmo or its database` : null;
}

function listeners(table: string, port: number): Listener[] {
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  return table.split("\n").flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    const [address, local] = (fields[1] ?? "").split(":");
    return local === hex && fields[3] === LISTEN ? [{ address, inode: fields[9] }] : [];
  });
}

const reachableHost = (found: Listener[]) => {
  const hosts = found.map((item) => REACHABLE.get(item.address));
  return hosts.every(Boolean) ? hosts.find((host) => host === "127.0.0.1") ?? hosts[0] : undefined;
};

/** Whether a /proc/net/tcp table shows a loopback or wildcard listener on the port and no other kind. */
export const listeningIn = (table: string, port: number): boolean => Boolean(reachableHost(listeners(table, port)));

function hostListeners(port: number): Listener[] {
  return ["/proc/net/tcp", "/proc/net/tcp6"].flatMap((file) => {
    try { return listeners(readFileSync(file, "utf8"), port); } catch { return []; }
  });
}

const socketsOf = (found: Listener[]) => found.map((item) => item.inode).sort().join();

/** The sockets listening on a host port, as one comparable string; "" when none does. */
export const hostSockets = (port: number): string => socketsOf(hostListeners(port));

// Every process holding one of the sockets, by inode; another user's processes cannot be read and are left out.
function holders(inodes: Set<string>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let fds: string[];
    try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      let link: string;
      try { link = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      const inode = link.startsWith("socket:[") ? link.slice(8, -1) : "";
      if (inodes.has(inode)) out.set(inode, [...(out.get(inode) ?? []), Number(pid)]);
    }
  }
  return out;
}

// The sessions whose shells a process came from, as labels. A child agent's shell carries its own id beside any it inherited.
function shellLabels(pid: number): string[] {
  let environ: string;
  try { environ = readFileSync(`/proc/${pid}/environ`, "utf8"); } catch { return []; }
  return environ.split("\0").flatMap((entry) => {
    const at = entry.indexOf("=");
    return SESSION_IDS.has(entry.slice(0, at)) && entry.length > at + 1 ? [sessionLabel(entry.slice(at + 1))] : [];
  });
}

/**
 * Whether a host port belongs to the session: every process holding its listening sockets must carry only this
 * session's id or, with no id, descend from the session's own recorded process. `sessions` lists every project's
 * sessions; `nativeId` is the conversation a runner-owned session runs now, which a pad restart changes.
 */
export function checkHostPort({ port, address, nativeId, sessions, reserved }: {
  port: number; address: string; nativeId?: unknown; sessions: Session[]; reserved: Set<number>;
}): PortCheck {
  const problem = portProblem(port, reserved);
  if (problem) return { error: problem };
  const live = sessions.filter((item) => item.online && isRunning({ pid: item.pid, start: item.pidStart }));
  if (!live.some((item) => item.id === address)) return { error: "the session is offline" };
  const found = hostListeners(port);
  if (!found.length) return { error: `Nothing listens on port ${port}` };
  const host = reachableHost(found);
  if (!host) return { error: `port ${port} must listen on loopback or every address` };
  const own = new Set([address.split("#")[1], sessionLabel(nativeId)]);
  const at = (pid: number) => live.filter((item) => item.pid === pid);
  const nearest = (pid: number) => {
    for (let up = parentPid(pid); up && up > 1; up = parentPid(up)) if (at(up).length) return at(up);
    return [];
  };
  const ours = (pid: number) => {
    if (at(pid).length) return false;
    const above = nearest(pid);
    const labels = shellLabels(pid);
    if (!labels.length) return above.length === 1 && above[0].id === address && above[0].event !== "owned";
    // The runner and the OpenCode service serve many sessions; any other harness process above names one the label must match.
    const shared = above.some((item) => item.event === "owned" || item.harness === "opencode");
    return labels.every((label) => own.has(label)) && (!above.length || shared || above.some((item) => item.id === address));
  };
  const held = holders(new Set(found.map((item) => item.inode)));
  if (!found.every((item) => held.get(item.inode)?.every(ours))) return { error: `port ${port} is not a process of this session` };
  return { host, sockets: socketsOf(found) };
}

/** A proposal's validated fields; the UI builds the card from these, never from the agent's own summary. */
export function previewRequest(port: unknown, reason: unknown): { port: number; reason: string; error?: undefined } | { error: string } {
  const problem = portProblem(port, new Set());
  if (problem) return { error: problem };
  const text = typeof reason === "string" ? stripControl(reason).replace(/[\p{C}\s]+/gu, " ").trim() : "";
  if (!text || text.length > PREVIEW_REASON_MAX) return { error: `reason must be 1 to ${PREVIEW_REASON_MAX} printable characters` };
  return { port: port as number, reason: text };
}

/** Posts the card for a port this session listens on. Nothing opens here: the operator's tap checks the port again. */
export async function proposePreview(cfg: Cfg, args: { port?: unknown; reason?: unknown }, { env = process.env, harness = "other" }: { env?: Env; harness?: string } = {}): Promise<{ id: string; status: "pending"; port: number; note: string }> {
  const request = previewRequest(args.port, args.reason);
  if (request.error !== undefined) throw new Error(request.error);
  if (!cfg.session) throw new Error("give this session's label");
  const { port, reason } = request;
  const reserved = reservedPorts(env, cfg.url);
  const address = `${cfg.peer}#${cfg.session}`;
  const check = env.OPENSHELL_SANDBOX
    ? { error: portProblem(port, reserved) ?? (reachableHost(hostListeners(port)) ? undefined : `Nothing listens on loopback port ${port}`) }
    : checkHostPort({ port, address, nativeId: readOwned(cfg, cfg.session)?.nativeId, sessions: listSessions(cfg), reserved });
  if (check.error) throw new Error(check.error);
  const id = randomBytes(6).toString("hex");
  const now = Date.now();
  const message = fitApprovalEnvelope("approval", {
    from: cfg.peer, session: cfg.session, harness, id, tool: PREVIEW_TOOL, summary: `Port ${port} | ${reason}`,
    expiresAt: now + CARD_TTL_MS, port, reason, ts: new Date(now).toISOString(),
  }, undefined, cfg.wire);
  if (!message) throw new Error("the proposal is over the wire limit");
  await publish(cfg, broadcastTopic(cfg.project), message, { title: `Preview from ${address}: port ${port}`, priority: 4 });
  return { id, status: "pending", port, note: "The operator decides on a card; the outcome reaches you as a message." };
}
