// Preview proposals: which ports a session may offer, and the card an offer puts on the bus.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { checkHostPort, inTailnet, listeningIn, previewsEnabled, previewRequest, proposePreview, reservedPorts, tailnetAddress } from "../lib/previews.ts";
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

test("an unlabelled port of a session that shares its recorded process, or is offline, is refused", async (t) => {
  const { cfgs: [a], list } = await sessions(t);
  const check = (sessionsNow) => checkHostPort({ port: a.port, address: a.address, sessions: sessionsNow, reserved: NONE });
  assert.match(check(list().map((s) => ({ ...s, event: "owned" }))).error, /not a process of this session/);
  assert.match(check([...list(), { ...list()[0], id: "alice#ffffffffffffffff" }]).error, /not a process of this session/);
  assert.match(check(list().map((s) => ({ ...s, online: false }))).error, /offline/);
});

// Two sessions the runner owns: both records hold the runner's process, here the test's own.
async function owned(t, harness = "claude") {
  const stateDir = tempDir(t, "temmo-preview-owned-");
  const ids = ["owned-native-a", "owned-native-b"];
  const cfgs = ids.map((id) => ({ stateDir, project: "demo", peer: harness, peers: [harness], session: sessionLabel(id) }));
  for (const [i, cfg] of cfgs.entries()) await recordSession(cfg, { id: ids[i], cwd: process.cwd(), harness, event: "owned", proc: { pid: process.pid, start: processStart(process.pid) } });
  const check = (i, port, extra = {}) => checkHostPort({ port, address: `${harness}#${cfgs[i].session}`, sessions: listSessions(cfgs[0]), reserved: NONE, ...extra });
  return { ids, check };
}

for (const [harness, name] of [["claude", "CLAUDE_CODE_SESSION_ID"], ["codex", "CODEX_THREAD_ID"], ["cursor", "CURSOR_CONVERSATION_ID"], ["cursor", "GROK_SESSION_ID"], ["opencode", "OPENCODE_SESSION_ID"], ["pi", "PI_SESSION_ID"]]) {
  test(`a runner-owned ${harness} session offers a detached dev server its shell labelled with ${name}`, async (t) => {
    const { ids, check } = await owned(t, harness);
    const { port } = await sessionProcess(t, { label: { [name]: ids[0] }, detached: true });
    assert.equal(check(0, port).host, "127.0.0.1");
    assert.match(check(1, port).error, /not a process of this session/, "another session's label");
  });
}

test("a server a child agent started carries the child's own id too, so neither session can offer it", async (t) => {
  const { ids, check } = await owned(t);
  const { port } = await sessionProcess(t, { label: { CLAUDE_CODE_SESSION_ID: ids[0], CODEX_THREAD_ID: ids[1] }, detached: true });
  assert.match(check(0, port).error, /not a process of this session/);
  assert.match(check(1, port).error, /not a process of this session/);
});

test("a session that restarted under a new native id still offers its ports", async (t) => {
  const { check } = await owned(t);
  const { port } = await sessionProcess(t, { label: { CLAUDE_CODE_SESSION_ID: "after-restart" }, detached: true });
  assert.match(check(0, port).error, /not a process of this session/);
  assert.equal(check(0, port, { nativeId: "after-restart" }).host, "127.0.0.1");
});

test("a label refuses what ancestry alone would allow, and the other way round", async (t) => {
  const { cfgs: [a], list } = await sessions(t, 1, { label: { CLAUDE_CODE_SESSION_ID: "someone-else" } });
  assert.match(checkHostPort({ port: a.port, address: a.address, sessions: list(), reserved: NONE }).error, /not a process of this session/);
  // A process under another terminal session's harness that inherited this session's id, as that harness's own helpers do.
  const both = await sessions(t, 2, { label: { CLAUDE_CODE_SESSION_ID: "preview-session-0" } });
  const [first, second] = both.cfgs;
  assert.equal(checkHostPort({ port: first.port, address: first.address, sessions: both.list(), reserved: NONE }).host, "127.0.0.1");
  assert.match(checkHostPort({ port: second.port, address: first.address, sessions: both.list(), reserved: NONE }).error, /not a process of this session/);
});

test("a labelled session offers its port while a native subagent shares its process", async (t) => {
  const { cfgs: [a], list } = await sessions(t, 1, { label: { CLAUDE_CODE_SESSION_ID: "preview-session-0" } });
  const now = [...list(), { ...list()[0], id: "alice#ffffffffffffffff" }];
  assert.equal(checkHostPort({ port: a.port, address: a.address, sessions: now, reserved: NONE }).host, "127.0.0.1");
});

test("temmo's own ports, the database and the OpenCode service are always reserved", (t) => {
  const state = tempDir(t, "temmo-preview-xdg-");
  mkdirSync(join(state, "opencode"));
  writeFileSync(join(state, "opencode", "service.json"), JSON.stringify({ url: "http://127.0.0.1:9004" }));
  const ports = reservedPorts({ TEMMO_UI_PORT: "9001", TEMMO_PG_PORT: "9002", XDG_STATE_HOME: state }, "http://127.0.0.1:9003");
  for (const port of [8794, 8795, 5432, 4096, 9001, 9002, 9003, 9004]) assert.ok(ports.has(port), String(port));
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

test("only a complete IPv4 address counts as a tailnet address", () => {
  for (const address of ["100.64.0.0", "100.127.255.255"]) assert.equal(inTailnet(address), true, address);
  for (const address of ["100.100", "100.64.0.1.evil", "100.64.0", "100.64.0.256", " 100.64.0.1", "::ffff:100.64.0.1", ""]) assert.equal(inTailnet(address), false, address);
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
