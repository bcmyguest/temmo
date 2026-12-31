// Dev server previews on the UI server (docs/previews.md): opens a proposed port on the operator's tap, lists it, and closes it.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PREVIEW_ID, checkHostPort, hostSockets, listeningIn, portProblem, previewsEnabled, reservedPorts, tailnetAddress } from "../../lib/previews.ts";
import { isRunning, processStart } from "../../lib/process.ts";
import { execArgv, forwardPort, runTool } from "../../lib/sandbox.ts";
import { sessionSandbox } from "../../lib/session-box.ts";
import { listSessions, readOwned, type Session, type SessionCfg } from "../../lib/sessions/registry.ts";
import { readJson, writeFileAtomic } from "../../lib/store.ts";
import { CLOSED_REQUEST, PREVIEW_SWITCHED } from "../lib/a2ui.js";
import { openGateway, type Gateway } from "./preview-gateway.ts";

const LIFETIME_MS = 60 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;
const SWEEP_MS = 3000;
const FORWARD_TIMEOUT_MS = 20_000;
const PAGE = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" };

type Cfg = SessionCfg & { url?: string };
export type PreviewRecord = {
  id: string; project: string; session: string; port: number; reason: string; place: "host" | "sandbox"; status: "open" | "closed";
  by: string; expiresAt: number; openedAt?: number; closedAt?: number; why?: string;
  /** The UI server that holds the gateway; a record whose server is gone is closed. */
  server: { pid: number; start: string | null };
  /** The sandbox forward's process, for the next UI server to end if this one is killed. */
  forward?: Forward;
};
type Forward = { pid?: number; start: string | null; sandbox: string };
type Upstream = { host: string; port: number; sockets?: string; forward?: ChildProcess };
type Live = { cfg: Cfg; record: PreviewRecord; upstream: Upstream; gateway: Gateway; proc: { pid?: number; start?: string } };
export type ShownPreview = Omit<PreviewRecord, "server" | "forward">;
export type PreviewAnswer = { opened: boolean; why?: string };
export type PreviewSnapshot = { previews?: ShownPreview[] };
type Request = { id: string; session: string; port: number; reason: string; by: string };
type Options = {
  env: NodeJS.ProcessEnv; hosted: boolean; now: () => number; broadcast: () => void; uiOrigin: string;
  /** Every watched project's config: a port's owner is looked up among all their sessions. */
  projects: () => Cfg[];
  hidden: () => Set<string>;
  /** The address gateways bind: the tailnet interface's, or loopback in tests. */
  address?: () => string | null;
};

const escaped = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const forwardArgs = (sandbox: string, port: number) => ["forward", "service", sandbox, "--target-port", String(port), "--local", "127.0.0.1:0"];
const shownOf = ({ server: _server, forward: _forward, ...shown }: PreviewRecord): ShownPreview => shown;
const failure = (status: number, message: string) => Object.assign(new Error(message), { status });

export function previewsUi({ env, hosted, now, broadcast, uiOrigin, projects, hidden, address = tailnetAddress }: Options) {
  const records = new Map<string, PreviewRecord>();
  const live = new Map<string, Live>();
  const switching = new Set<string>();
  const server = { pid: process.pid, start: processStart(process.pid) };
  const openshell = env.TEMMO_OPENSHELL_BIN || "openshell";
  let stopped = false;

  const dirOf = (cfg: Cfg) => join(cfg.stateDir, cfg.project, "previews");
  const reserved = (cfg: Cfg) => new Set([...reservedPorts(env, cfg.url), Number(env.PORT)]);
  const everySession = () => projects().flatMap((cfg) => listSessions(cfg));
  const checkHost = (cfg: Cfg, record: { port: number; session: string }) => checkHostPort({ port: record.port, address: record.session, nativeId: readOwned(cfg, record.session.split("#")[1])?.nativeId, sessions: everySession(), reserved: reserved(cfg) });

  const write = (cfg: Cfg, record: PreviewRecord) => writeFileAtomic(join(dirOf(cfg), `${record.id}.json`), `${JSON.stringify(record)}\n`);
  function save(cfg: Cfg, record: PreviewRecord) {
    records.set(record.id, record);
    write(cfg, record);
    broadcast();
  }

  function close(id: string, why: string) {
    const item = live.get(id);
    if (!item) return;
    live.delete(id);
    item.gateway.close();
    item.upstream.forward?.kill();
    save(item.cfg, { ...item.record, status: "closed", closedAt: now(), why });
  }

  // Why a host preview's port no longer belongs to its session, or null. A dev server that rebinds is checked in full again.
  function portLost(item: Live): string | null {
    if (item.record.place === "sandbox" || hostSockets(item.record.port) === item.upstream.sockets) return null;
    const check = checkHost(item.cfg, item.record);
    if (check.error !== undefined) return hostSockets(item.record.port) ? "The port changed owner" : `Port ${item.record.port} stopped listening`;
    item.upstream.sockets = check.sockets;
    return check.host === item.upstream.host ? null : "The port changed owner";
  }

  function endReason(item: Live, sessions: Session[]): string | null {
    if (!previewsEnabled(env)) return "Previews were turned off";
    if (now() >= item.record.expiresAt) return "Its hour ran out";
    if (hidden().has(item.record.project)) return "Its project closed";
    const session = sessions.find((one) => one.id === item.record.session);
    if (!session?.online || !isRunning(item.proc)) return "Its session ended";
    return portLost(item);
  }

  function sweep() {
    if (!live.size) return;
    let sessions: Session[];
    try { sessions = everySession(); } catch { return; }
    for (const [id, item] of live) {
      const why = endReason(item, sessions);
      if (why) close(id, why);
    }
  }
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref();

  // Ends the forward a killed UI server left, only while its pid is still that start of that exact command.
  function endOrphan({ forward, port, id }: PreviewRecord) {
    if (!forward?.pid || !isRunning(forward)) return;
    try {
      const argv = readFileSync(`/proc/${forward.pid}/cmdline`, "utf8").split("\0").slice(0, -1);
      const args = forwardArgs(forward.sandbox, port);
      if (argv.slice(-args.length).join("\0") !== args.join("\0") || basename(argv.at(-args.length - 1) ?? "") !== basename(openshell)) return;
      process.kill(forward.pid);
    } catch (error) {
      console.error(`preview ${id}: could not end its leftover forward: ${(error as Error).message}`);
    }
  }

  // The sandbox comes from the runner's own record of the session, so a card cannot name another one.
  async function sandboxUpstream(cfg: Cfg, request: Request, record: PreviewRecord, lost: () => void): Promise<Upstream> {
    const problem = portProblem(request.port, reserved(cfg));
    if (problem) throw new Error(problem);
    const [harness, label] = request.session.split("#");
    const owned = readOwned(cfg, label);
    if (owned?.address !== request.session || owned.place !== "openshell") throw new Error("the runner has no sandbox on record for this session");
    const sandbox = sessionSandbox({ harness, project: cfg.project, patternRun: String(owned.patternRun ?? ""), cwd: String(owned.cwd ?? "") });
    const table = await runTool(openshell, execArgv({ openshell, sandbox, command: ["cat", "/proc/net/tcp", "/proc/net/tcp6"] }).slice(1), { env, timeoutMs: FORWARD_TIMEOUT_MS });
    if (!listeningIn(table.stdout, request.port)) throw new Error(`Nothing listens on loopback port ${request.port} in the session's sandbox`);
    const forward = spawn(openshell, forwardArgs(sandbox, request.port), { env, stdio: ["ignore", "pipe", "pipe"] });
    if (forward.pid) {
      record.forward = { pid: forward.pid, start: processStart(forward.pid), sandbox };
      write(cfg, { ...record, status: "closed" });
    }
    try {
      const port = await new Promise<number>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("openshell opened no forward")), FORWARD_TIMEOUT_MS);
        let text = "";
        const read = (chunk: Buffer) => {
          text += chunk;
          const found = forwardPort(text);
          if (found) { clearTimeout(timeout); resolve(found); }
        };
        forward.stdout.on("data", read);
        forward.stderr.on("data", read);
        forward.on("error", reject);
        forward.on("exit", () => { clearTimeout(timeout); reject(new Error("openshell opened no forward")); lost(); });
      });
      return { host: "127.0.0.1", port, forward };
    } catch (error) {
      forward.kill();
      throw error;
    }
  }

  async function open(cfg: Cfg, request: Request, record: PreviewRecord) {
    const bind = address();
    if (!bind) throw new Error("this machine has no tailnet address");
    if (uiOrigin && new URL(uiOrigin).hostname === bind) throw new Error("the Temmo UI already uses the tailnet address as its host");
    const session = listSessions(cfg).find((item) => item.id === request.session);
    if (!session?.online) throw new Error("the session is offline");
    let upstream: Upstream;
    if (record.place === "sandbox") upstream = await sandboxUpstream(cfg, request, record, () => { if (live.get(request.id)?.record === record) close(request.id, "The sandbox connection ended"); });
    else {
      const check = checkHost(cfg, request);
      if (check.error !== undefined) throw new Error(check.error);
      upstream = { host: check.host, port: request.port, sockets: check.sockets };
    }
    const allowed = () => {
      const item = live.get(request.id);
      const why = item && portLost(item);
      if (why) close(request.id, why);
      return live.has(request.id);
    };
    const gateway = await openGateway({ id: request.id, address: bind, upstream, port: request.port, maxAgeMs: LIFETIME_MS, allowed }).catch((error: Error) => {
      upstream.forward?.kill();
      throw error;
    });
    const gone = stopped || !previewsEnabled(env) || (upstream.forward && upstream.forward.exitCode !== null);
    // Cookies ignore ports, so two open previews could send requests as each other's holder.
    if (!gone) for (const id of [...live.keys()]) close(id, PREVIEW_SWITCHED);
    live.set(request.id, { cfg, record, upstream, gateway, proc: { pid: session.pid, start: session.pidStart } });
    save(cfg, record);
    if (gone) {
      close(request.id, "It closed while opening");
      throw new Error("it closed while opening");
    }
  }

  function page(title: string, detail: string, status: number) {
    return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>${title}</title><style>:root{color-scheme:light dark}body{font:1rem/1.5 system-ui;margin:15vh auto;max-width:28rem;padding:0 1rem}a{color:inherit;display:inline-block;padding:.65rem 0}</style><h1>${title}</h1><p>${escaped(detail)}</p><a href="/">Back to Temmo</a></html>`, { status, headers: PAGE });
  }

  return {
    /** Closes the records a dead UI server left open and drops those over a day old. */
    recover(cfg: Cfg): void {
      if (hosted) return;
      let files: string[];
      try { files = readdirSync(dirOf(cfg)); } catch { return; }
      for (const file of files.filter((name) => PREVIEW_ID.test(name.replace(/\.json$/, "")))) {
        const record = readJson(join(dirOf(cfg), file)) as PreviewRecord | null;
        if (record && !isRunning(record.server)) endOrphan(record);
        if (!record || record.expiresAt + KEEP_MS < now()) rmSync(join(dirOf(cfg), file), { force: true });
        else if (record.status === "open" && !isRunning(record.server)) save(cfg, { ...record, status: "closed", closedAt: now(), why: "Temmo restarted" });
        else records.set(record.id, record);
      }
    },
    /** The operator's answer to a card. Its record is created exclusively, so one card opens at most once. */
    async answer(cfg: Cfg, request: Request, decision: "allow" | "deny"): Promise<PreviewAnswer> {
      if (decision === "allow" && !previewsEnabled(env)) throw failure(403, "Previews are off. Turn them on in Settings.");
      const openedAt = now();
      const base: PreviewRecord = { ...request, project: cfg.project, status: "closed", expiresAt: openedAt + LIFETIME_MS, server,
        place: readOwned(cfg, request.session.split("#")[1])?.place === "openshell" ? "sandbox" : "host" };
      mkdirSync(dirOf(cfg), { recursive: true, mode: 0o700 });
      try { writeFileSync(join(dirOf(cfg), `${request.id}.json`), `${JSON.stringify(base)}\n`, { flag: "wx", mode: 0o600 }); } catch (error) {
        throw (error as NodeJS.ErrnoException).code === "EEXIST" ? failure(409, CLOSED_REQUEST) : error;
      }
      if (decision === "deny") {
        save(cfg, { ...base, why: "You denied it" });
        return { opened: false };
      }
      try {
        await open(cfg, request, { ...base, status: "open", openedAt });
        return { opened: true };
      } catch (error) {
        const why = (error as Error).message;
        save(cfg, { ...(records.get(request.id) ?? base), status: "closed", why });
        return { opened: false, why };
      }
    },
    /** Opens again a preview the operator allowed and that closed only because another one opened, for a new hour. */
    async reopen(id: string): Promise<ShownPreview> {
      const old = records.get(id);
      const cfg = old && !hidden().has(old.project) && projects().find((item) => item.project === old.project);
      if (!old || !cfg) throw failure(404, "Unknown preview");
      if (!previewsEnabled(env)) throw failure(403, "Previews are off. Turn them on in Settings.");
      sweep();
      if (!live.has(id)) {
        if (switching.has(id)) throw failure(409, "This preview is opening already.");
        if (!old.openedAt || old.why !== PREVIEW_SWITCHED) throw failure(409, "This preview closed for good. Ask the agent for a new one.");
        const { why: _why, closedAt: _closedAt, forward: _forward, ...kept } = old;
        const openedAt = now();
        switching.add(id);
        try { await open(cfg, old, { ...kept, status: "open", openedAt, expiresAt: openedAt + LIFETIME_MS, server }); } catch (error) {
          // It never opened, so the operator can try again.
          if (records.get(id) === old) save(cfg, old);
          throw failure(409, (error as Error).message);
        } finally { switching.delete(id); }
      }
      return shownOf(records.get(id) ?? old);
    },
    /** {previews} of the view's sessions, newest first; {} when none was opened. */
    snapshot(cfg: Cfg, addresses: string[]): PreviewSnapshot {
      const list = [...records.values()].filter((item) => item.project === cfg.project && item.openedAt && addresses.includes(item.session));
      if (!list.length) return {};
      return { previews: list.sort((a, b) => Number(b.openedAt) - Number(a.openedAt)).map(shownOf) };
    },
    /** GET: into an open preview through a one-use ticket, or a page saying why it closed. */
    link(id: string): Response {
      const record = records.get(id);
      if (!record || hidden().has(record.project)) return page("Unknown preview", "Temmo has no preview under this link.", 404);
      sweep();
      const item = live.get(id);
      if (item) return new Response(null, { status: 303, headers: { location: item.gateway.ticket(), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
      return page("This preview closed", `${records.get(id)?.why ?? "It is open on another Temmo server"}.`, 410);
    },
    close,
    sweep,
    stop(): void {
      stopped = true;
      clearInterval(timer);
      for (const id of [...live.keys()]) close(id, "Temmo restarted");
    },
  };
}
