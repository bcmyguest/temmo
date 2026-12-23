// Preview proposals: which ports a session may offer, and the card an offer puts on the bus.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { checkHostPort, listeningIn, previewsEnabled, previewRequest, proposePreview, reservedPorts, tailnetAddress } from "../lib/previews.ts";
import { processStart } from "../lib/process.ts";
import { listSessions, recordSession } from "../lib/sessions/registry.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sessionProcess } from "./helpers/preview-session.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NONE = new Set();

async function sessions(t, count = 1, extra = {}) {
  const stateDir = tempDir(t, "temmo-preview-");
  const cfgs = [];
  for (let i = 0; i < count; i++) {
    const id = `preview-session-${i}`;
    const proc = await sessionProcess(t, extra);
    const cfg = { stateDir, project: "demo", peer: "alice", peers: ["alice"], session: sessionLabel(id) };
    await recordSession(cfg, { id, cwd: process.cwd(), harness: "claude", event: "SessionStart", proc: { pid: proc.pid, start: processStart(proc.pid) } });
    cfgs.push({ ...cfg, address: `alice#${cfg.session}`, port: proc.port, pid: proc.pid });
  }
  return { cfgs, list: () => listSessions(cfgs[0]) };
}

test("a session offers a port its own child process listens on, and nobody else's", async (t) => {
  const { cfgs: [a, b], list } = await sessions(t, 2);
  assert.equal(checkHostPort({ port: a.port, address: a.address, sessions: list(), reserved: NONE }).host, "127.0.0.1");
  assert.match(checkHostPort({ port: b.port, address: a.address, sessions: list(), reserved: NONE }).error, /not a process of this session/);
  const other = createServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  assert.match(checkHostPort({ port: other.address().port, address: a.address, sessions: list(), reserved: NONE }).error, /not a process of this session/);
});

test("a free port, a reserved port and a low port are refused", async (t) => {
  const { cfgs: [a], list } = await sessions(t);
  const base = { address: a.address, sessions: list() };
  assert.match(checkHostPort({ ...base, port: a.port, reserved: new Set([a.port]) }).error, /reserved/);
  assert.match(checkHostPort({ ...base, port: 80, reserved: NONE }).error, /1024/);
  const gone = createServer().listen(0, "127.0.0.1");
  await once(gone, "listening");
  const free = gone.address().port;
  gone.close();
  await once(gone, "close");
  assert.match(checkHostPort({ ...base, port: free, reserved: NONE }).error, /Nothing listens/);
});

test("a port bound to another address than loopback or the wildcard is refused", async (t) => {
  const { cfgs: [a], list } = await sessions(t, 1, { host: "127.0.0.2" });
  assert.match(checkHostPort({ port: a.port, address: a.address, sessions: list(), reserved: NONE }).error, /loopback/);
});

test("a session whose recorded process is the runner's or another session's is refused", async (t) => {
  const { cfgs: [a], list } = await sessions(t);
  const check = (sessionsNow) => checkHostPort({ port: a.port, address: a.address, sessions: sessionsNow, reserved: NONE });
  assert.match(check(list().map((s) => ({ ...s, event: "owned" }))).error, /runner/);
  assert.match(check([...list(), { ...list()[0], id: "alice#ffffffffffffffff" }]).error, /shares/);
  assert.match(check(list().map((s) => ({ ...s, online: false }))).error, /offline/);
});

test("temmo's own ports and the database are always reserved", () => {
  const ports = reservedPorts({ TEMMO_UI_PORT: "9001", TEMMO_PG_PORT: "9002" }, "http://127.0.0.1:9003");
  for (const port of [8794, 8795, 5432, 4096, 9001, 9002, 9003]) assert.ok(ports.has(port), String(port));
});

test("the sandbox's own /proc/net/tcp says whether the port listens there", () => {
  const row = (local, state) => `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 4242 1`;
  assert.equal(listeningIn(row("0100007F:1435", "0A"), 5173), true);
  assert.equal(listeningIn(row("0100007F:1435", "01"), 5173), false, "a connection is not a listener");
  assert.equal(listeningIn(row("0100007F:1436", "0A"), 5173), false);
});

test("the tailnet address comes only from a tailscale interface in 100.64.0.0/10", () => {
  const v4 = (address) => [{ family: "IPv4", address, internal: false }];
  assert.equal(tailnetAddress({ eth0: v4("192.168.1.4"), tailscale0: v4("100.101.102.103") }), "100.101.102.103");
  assert.equal(tailnetAddress({ eth0: v4("100.101.102.103") }), null, "a carrier-grade NAT address on another interface");
  assert.equal(tailnetAddress({ tailscale0: v4("203.0.113.9") }), null);
  assert.equal(tailnetAddress({ tailscale0: v4("100.128.0.1") }), null);
});

test("previews are off without the setting", () => {
  assert.equal(previewsEnabled({ HOME: "/nonexistent", XDG_CONFIG_HOME: "/nonexistent" }), false);
});

test("a request needs a port number and a printable reason", () => {
  assert.match(previewRequest(5173.5, "x").error, /port/);
  assert.match(previewRequest("5173", "x").error, /port/);
  assert.match(previewRequest(5173, " ").error, /reason/);
  assert.deepEqual(previewRequest(5173, " the new form\u202e "), { port: 5173, reason: "the new form" });
});

test("an offer posts one card and opens nothing", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { cfgs: [a, b] } = await sessions(t, 2);
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "alice", stateDir: a.stateDir })), session: a.session };
  const env = peerEnv(fake, { stateDir: a.stateDir });
  await assert.rejects(proposePreview(cfg, { port: b.port, reason: "x" }, { env }), /not a process of this session/);
  assert.equal(fake.state.publishes.length, 0);
  const offer = await proposePreview(cfg, { port: a.port, reason: "the new form" }, { env });
  assert.equal(offer.status, "pending");
  const [card] = fake.state.publishes.map((p) => parseWireEnvelope(p.message));
  assert.deepEqual([card.kind, card.tool, card.id, card.session, card.port, card.reason], ["approval", "open_preview", offer.id, a.session, a.port, "the new form"]);
});

test("the tool is offered on the host only with the setting on, and never in a builder", async () => {
  const { PREVIEW_OPS } = await import("../lib/surfaces/preview-ops.ts");
  const [op] = PREVIEW_OPS;
  const off = { HOME: "/nonexistent", XDG_CONFIG_HOME: "/nonexistent" };
  assert.equal(op.available(off), false);
  assert.equal(op.available({ ...off, OPENSHELL_SANDBOX: "1" }), true, "a sandbox cannot read the host's setting; the host refuses the tap");
  assert.equal(op.available({ ...off, OPENSHELL_SANDBOX: "1", TEMMO_BUILDER: "1" }), false);
});
