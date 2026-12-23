// Previews on the UI server: only the operator's tap opens one, the gateway serves only its key holder, and every end closes it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { broadcastTopic, inboxTopic, loadConfig, sessionLabel } from "../lib/config.ts";
import { parseWireEnvelope } from "../lib/agui.ts";
import { proposePreview } from "../lib/previews.ts";
import { processStart } from "../lib/process.ts";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { recordSession, writeOwned } from "../lib/sessions/registry.ts";
import { peerAllowed } from "../web/server/preview-gateway.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sessionProcess } from "./helpers/preview-session.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { scaled } from "./helpers/time.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const origin = "https://ui.example.test";
const auth = { user: (request) => (request.headers.get("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };
const SIGNED_IN = { "x-test-login": "op" };

async function until(read, what) {
  const end = Date.now() + scaled(8000);
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

async function setup(t, { on = true, address = () => "127.0.0.1", hosted = false, now, extraEnv = {}, owned = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  // Closing a UI server writes to the state dir, and hooks run in order, so this one goes before the dir's removal.
  const servers = [];
  t.after(() => { for (const server of servers) server.close(); });
  const config = tempDir(t, "temmo-preview-config-");
  const stateDir = tempDir(t, "temmo-preview-state-");
  mkdirSync(join(config, "temmo"), { recursive: true });
  const defaults = join(config, "temmo", "defaults.json");
  writeFileSync(defaults, JSON.stringify(on ? { previews: true } : {}));
  const env = (peer) => peerEnv(fake, { peer, stateDir, XDG_CONFIG_HOME: config, ...extraEnv });
  const id = "preview-ui-session";
  // A runner-owned session's record holds the runner's process, here the test's own, and its dev server outlives the turn's shell.
  const proc = await sessionProcess(t, owned ? { label: { CLAUDE_CODE_SESSION_ID: id }, detached: true } : {});
  const agent = { ...loadConfig(env("alice")), session: sessionLabel(id) };
  await recordSession(agent, { id, cwd: process.cwd(), harness: "claude", event: owned ? "owned" : "SessionStart", proc: { pid: owned ? process.pid : proc.pid, start: processStart(owned ? process.pid : proc.pid) } });
  const ownedRecord = (status) => writeOwned(agent, { label: agent.session, address: `alice#${agent.session}`, nativeId: id, status, place: "worktree" });
  if (owned) ownedRecord("idle");
  const make = () => {
    const server = createUi({ cfg: loadConfig(env("operator")), allowedOrigin: origin, env: env("operator"), auth, hosted, previewAddress: address, ...(now ? { now } : {}) });
    servers.push(server);
    return server;
  };
  const ui = make();
  const tap = (cardId, decision = "allow", headers = {}) => ui.handle(new Request(origin + "/api/approve", {
    method: "POST", headers: { origin, "content-type": "application/json", ...SIGNED_IN, ...headers }, body: JSON.stringify({ project: "demo", id: cardId, decision }),
  }), "approve");
  const link = (cardId, method = "GET", headers = {}, target = ui) => target.preview(new Request(`${origin}/api/preview/${cardId}`, { method, headers: { ...SIGNED_IN, ...(method === "GET" ? {} : { origin }), ...headers } }), cardId);
  const propose = async () => {
    const offer = await proposePreview(agent, { port: proc.port, reason: "the new form" }, { env: env("alice") });
    // The hub reads the card off the bus a moment later.
    await until(async () => (await tap(offer.id, "peek")).status !== 404, "the card reaches the UI server");
    return offer.id;
  };
  const opened = async () => {
    const cardId = await propose();
    const response = await tap(cardId);
    assert.equal(response.status, 201, await response.clone().text());
    return { id: cardId, body: await response.json() };
  };
  const enter = async (cardId) => {
    const ticket = (await link(cardId)).headers.get("location");
    const first = await fetch(ticket, { redirect: "manual" });
    assert.equal(first.status, 303);
    return { ticket, base: new URL(ticket).origin, cookie: first.headers.getSetCookie()[0].split(";")[0], setCookie: first.headers.getSetCookie()[0] };
  };
  const closedBecause = async (cardId, pattern) => {
    const response = await until(async () => { const r = await link(cardId); return r.status === 410 && r; }, "the preview closes");
    assert.match(await response.text(), pattern);
  };
  const state = () => JSON.parse(readFileSync(join(stateDir, "demo", "previews", readdirSync(join(stateDir, "demo", "previews"))[0]), "utf8"));
  const snapshot = async () => {
    const ctrl = new AbortController();
    try {
      const url = `${origin}/api/events?project=demo&harness=alice&session=${encodeURIComponent(`alice#${agent.session}`)}`;
      for await (const frame of sse(ui.events(new Request(url, { headers: SIGNED_IN, signal: ctrl.signal })))) if (frame.event === "state") return frame.data;
    } finally { ctrl.abort(); }
    return assert.fail("no state frame");
  };
  return { ownedRecord, fake, ui, make, env, agent, proc, defaults, stateDir, tap, link, propose, opened, enter, closedBecause, state, snapshot };
}

function raw(base, { path = "/", headers = {}, localAddress } = {}) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const request = http.request({ host: url.hostname, port: url.port, path, headers, localAddress }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    request.on("upgrade", (response, socket, head) => resolve({ status: response.statusCode, socket, head: head.toString() }));
    request.on("error", reject);
    request.end();
  });
}

test("a proposal, a forged bus reply and an unsigned or cross-origin tap open nothing", async (t) => {
  const { fake, tap, link, propose, stateDir } = await setup(t);
  const id = await propose();
  assert.equal((await link(id)).status, 404);
  fake.inject(broadcastTopic("demo"), `reply ${id} allow`);
  assert.equal((await tap(id, "allow", { "x-test-login": "" })).status, 401);
  assert.equal((await tap(id, "allow", { origin: "https://evil.example" })).status, 403);
  assert.equal((await link(id)).status, 404);
  assert.equal(existsSync(join(stateDir, "demo", "previews")), false);
});

test("the tap opens one gateway, and only a fresh link from the UI gets in", async (t) => {
  const { opened, link, enter, tap, proc } = await setup(t);
  const { id } = await opened();
  assert.equal((await tap(id)).status, 409, "a card opens once");
  const { ticket, base, cookie, setCookie } = await enter(id);
  assert.notEqual(new URL(ticket).origin, origin);
  assert.match(setCookie, /HttpOnly/);
  assert.equal((await fetch(ticket, { redirect: "manual" })).status, 403, "a link works once");
  assert.equal((await raw(base)).status, 403, "no cookie");
  assert.equal((await raw(base, { headers: { cookie, host: "evil.example" } })).status, 403, "another Host");
  assert.equal((await raw(base, { headers: { cookie, origin: "http://evil.example" } })).status, 403, "another Origin");
  const page = await raw(base, { path: "/a?b=1", headers: { cookie: `${cookie}; app=2`, referer: `${base}/x` } });
  assert.equal(page.status, 200);
  const seen = JSON.parse(page.body);
  assert.equal(seen.url, "/a?b=1");
  assert.equal(seen.headers.host, `localhost:${proc.port}`);
  assert.equal(seen.headers.cookie, "app=2", "the dev server never sees the preview's cookie");
  assert.deepEqual(page.headers["set-cookie"], ["app=1"]);
  assert.equal((await raw(base, { path: "/away", headers: { cookie } })).headers.location, "/there");
  assert.equal((await link(id, "GET", { "x-test-login": "" })).status, 401);
});

test("a WebSocket upgrade passes through with the cookie and dies with the preview", async (t) => {
  const { opened, enter, link } = await setup(t);
  const { id } = await opened();
  const { base, cookie } = await enter(id);
  const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "dGVzdA==", "sec-websocket-version": "13" };
  assert.equal((await raw(base, { headers: upgrade })).status, 403);
  const { status, socket } = await raw(base, { headers: { ...upgrade, cookie } });
  assert.equal(status, 101);
  const ended = new Promise((resolve) => { socket.on("close", resolve); socket.on("error", () => {}); socket.resume(); });
  assert.equal((await link(id, "DELETE")).status, 200);
  await ended;
  await assert.rejects(raw(base, { headers: { cookie } }), /ECONNREFUSED/);
});

test("the session's view lists the preview, open then closed by the operator", async (t) => {
  const { opened, link, snapshot, closedBecause } = await setup(t);
  const { id } = await opened();
  const [open] = (await snapshot()).previews;
  assert.deepEqual([open.id, open.status, open.reason], [id, "open", "the new form"]);
  assert.doesNotMatch(JSON.stringify(open), /key|ticket|cookie|server|forward|127\.0\.0\.1/);
  assert.equal((await link(id, "DELETE", { origin: "https://evil.example" })).status, 403);
  await link(id, "DELETE");
  await closedBecause(id, /You closed it/);
  assert.equal((await snapshot()).previews[0].status, "closed");
});

test("the preview closes when its session's process ends", async (t) => {
  const { opened, proc, closedBecause } = await setup(t);
  const { id } = await opened();
  proc.stop();
  await closedBecause(id, /session ended|stopped listening/);
});

test("a phone-started session's detached dev server opens, and closes when the session ends", async (t) => {
  const { opened, enter, ownedRecord, closedBecause } = await setup(t, { owned: true });
  const { id } = await opened();
  const { base, cookie } = await enter(id);
  assert.equal((await raw(base, { headers: { cookie } })).status, 200);
  ownedRecord("ended");
  await closedBecause(id, /session ended/);
});

test("the preview closes when the dev server stops", async (t) => {
  const { opened, enter, closedBecause } = await setup(t);
  const { id } = await opened();
  const { base, cookie } = await enter(id);
  await raw(base, { path: "/bye", headers: { cookie, connection: "close" } });
  await closedBecause(id, /stopped listening/);
});

test("the preview expires after an hour", async (t) => {
  let skew = 0;
  const { opened, closedBecause } = await setup(t, { now: () => Date.now() + skew });
  const { id } = await opened();
  skew = 61 * 60_000;
  await closedBecause(id, /hour/);
});

test("turning the setting off closes open previews and refuses new ones", async (t) => {
  const { ui, opened, propose, tap, closedBecause, defaults } = await setup(t);
  const { id } = await opened();
  const second = await propose();
  const put = (body, headers = {}) => ui.previews(new Request(origin + "/api/previews", { method: "PUT", headers: { origin, "content-type": "application/json", ...SIGNED_IN, ...headers }, body: JSON.stringify(body) }));
  assert.equal((await put({ previews: false }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await put({ previews: "no" })).status, 400);
  assert.equal((await put({ previews: false })).status, 200);
  assert.equal(JSON.parse(readFileSync(defaults, "utf8")).previews, false);
  await closedBecause(id, /turned off/);
  assert.match((await (await tap(second)).json()).error, /off/);
});

test("previews are off by default, and with them off a tap opens nothing", async (t) => {
  const { ui, propose, tap, stateDir } = await setup(t, { on: false });
  assert.equal((await (await ui.previews(new Request(origin + "/api/previews", { headers: SIGNED_IN }))).json()).previews, false);
  const response = await tap(await propose());
  assert.equal(response.status, 403);
  assert.equal(existsSync(join(stateDir, "demo", "previews")), false);
});

test("without a tailnet address the tap is refused and the agent is told", async (t) => {
  const { fake, agent, propose, tap, link } = await setup(t, { address: () => null });
  const id = await propose();
  const body = await (await tap(id)).json();
  assert.equal(body.status, "Refused");
  assert.match(body.why, /tailnet/);
  assert.equal((await link(id)).status, 410);
  const told = fake.state.publishes.filter((p) => p.topic === inboxTopic("demo", "alice")).map((p) => parseWireEnvelope(p.message));
  assert.equal(told.length, 1);
  assert.equal(told[0].toSession, agent.session);
  assert.match(told[0].body, /not opened/);
});

test("a preview left open by a dead UI server is closed at the next start", async (t) => {
  const { ui, make, opened, link, state, stateDir } = await setup(t);
  const { id } = await opened();
  const file = join(stateDir, "demo", "previews", `${id}.json`);
  const open = state();
  assert.equal(open.status, "open");
  ui.close();
  assert.equal(state().status, "closed", "a clean stop closes it too");
  writeFileSync(file, JSON.stringify({ ...open, server: { pid: process.pid, start: "0" } }));
  const next = make();
  const response = await link(id, "GET", {}, next);
  assert.equal(response.status, 410);
  assert.match(await response.text(), /restarted/);
});

test("opening a preview closes the one already open, so neither page can reach the other", async (t) => {
  const { opened, enter, closedBecause } = await setup(t);
  const { id: first } = await opened();
  const a = await enter(first);
  const { id: second } = await opened();
  const b = await enter(second);
  // A no-cors GET between previews: the browser sends both cookies, because cookies ignore ports, and no Origin.
  await assert.rejects(raw(a.base, { headers: { cookie: `${a.cookie}; ${b.cookie}` } }), /ECONNREFUSED/);
  await closedBecause(first, /another preview/);
  assert.equal((await raw(b.base, { headers: { cookie: `${a.cookie}; ${b.cookie}` } })).status, 200);
});

test("a preview that fails to open leaves the open one alone", async (t) => {
  let bind = "127.0.0.1";
  const { opened, propose, tap, enter } = await setup(t, { address: () => bind });
  const { id } = await opened();
  bind = null;
  assert.equal((await (await tap(await propose())).json()).status, "Refused");
  const { base, cookie } = await enter(id);
  assert.equal((await raw(base, { headers: { cookie } })).status, 200);
});

test("a peer outside the tailnet range is refused, even with the cookie", async (t) => {
  for (const peer of ["192.168.1.5", "100.63.255.255", "100.128.0.1", "203.0.113.9", "127.0.0.1", "::1", "", undefined]) assert.equal(peerAllowed("100.101.102.103", peer), false, String(peer));
  assert.equal(peerAllowed("100.101.102.103", "100.64.0.1"), true);
  const { opened, enter } = await setup(t);
  const { base, cookie } = await enter((await opened()).id);
  const answer = await raw(base, { headers: { cookie }, localAddress: "127.0.0.2" });
  assert.deepEqual([answer.status, answer.body], [403, "This preview is reachable only over the tailnet."]);
});

test("two cards under one id open nothing", async (t) => {
  const { fake, propose, tap } = await setup(t);
  const id = await propose();
  const card = fake.state.publishes.find((p) => p.message.includes(id));
  fake.inject(broadcastTopic("demo"), card.message.replace("the new form", "something else"));
  // The bus delivers in order: once this later card is known, so is the duplicate.
  await propose();
  assert.equal((await tap(id)).status, 409);
});

// The fake openshell runs `cat /proc/net/tcp` on this host and forwards to the port written in the sandbox's home.
async function boxed(t, { place = "openshell" } = {}) {
  const dir = tempDir(t, "temmo-preview-openshell-");
  const log = join(dir, "openshell.log");
  const all = await setup(t, { extraEnv: { TEMMO_OPENSHELL_BIN: fileURLToPath(new URL("./helpers/fake-openshell-forward.mjs", import.meta.url)), FAKE_OPENSHELL_STATE: join(dir, "state.json"), FAKE_OPENSHELL_LOG: log } });
  const { agent, proc } = all;
  const sandbox = harnessSandboxName("alice", "demo");
  const home = join(dir, "sandboxes", sandbox, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".fake-opencode-port"), String(proc.port));
  writeOwned(agent, { label: agent.session, address: `alice#${agent.session}`, status: "running", place });
  const forwards = () => readdirSync("/proc").filter((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(`${sandbox}\0--target-port\0${proc.port}\0`); } catch { return false; } }).map(Number);
  t.after(() => { for (const pid of forwards()) process.kill(pid, "SIGKILL"); });
  return { ...all, sandbox, forwards, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []) };
}

test("a sandboxed session's port opens through a forward to its own sandbox, and the forward ends with the preview", async (t) => {
  const { opened, enter, link, calls, sandbox, proc, forwards } = await boxed(t);
  const { id } = await opened();
  const { base, cookie } = await enter(id);
  assert.equal(JSON.parse((await raw(base, { headers: { cookie } })).body).headers.host, `localhost:${proc.port}`);
  const forward = calls().find((args) => args[0] === "forward");
  assert.deepEqual(forward, ["forward", "service", sandbox, "--target-port", String(proc.port), "--local", "127.0.0.1:0"]);
  assert.equal(forwards().length, 1);
  await link(id, "DELETE");
  await until(() => !forwards().length, "the forward exits");
});

test("the next UI server ends the forward a killed one left, and only that exact process", async (t) => {
  const { make, opened, state, stateDir, forwards } = await boxed(t);
  const { id } = await opened();
  const [pid] = forwards();
  const file = join(stateDir, "demo", "previews", `${id}.json`);
  const dead = { ...state(), server: { pid: process.pid, start: "0" } };
  assert.equal(dead.forward.pid, pid);
  const restart = (forward) => {
    writeFileSync(file, JSON.stringify({ ...dead, forward }));
    make().close();
  };
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => bystander.kill("SIGKILL"));
  const ended = new Promise((resolve) => { bystander.once("exit", resolve); });
  restart({ ...dead.forward, start: "1" });
  restart({ ...dead.forward, sandbox: "another-sandbox" });
  restart({ ...dead.forward, pid: bystander.pid, start: processStart(bystander.pid) });
  assert.deepEqual(forwards(), [pid], "a reused pid or another command is left alone");
  assert.equal(bystander.signalCode, null);
  restart(dead.forward);
  await until(() => !forwards().length, "the orphaned forward exits");
  assert.equal(bystander.signalCode, null);
  bystander.kill("SIGKILL");
  assert.equal(await ended, null);
});

test("the closed page escapes the reason", async (t) => {
  const { make, opened, link, state, stateDir } = await setup(t);
  const { id } = await opened();
  await link(id, "DELETE");
  writeFileSync(join(stateDir, "demo", "previews", `${id}.json`), JSON.stringify({ ...state(), why: "<img src=x>" }));
  const next = make();
  const html = await (await link(id, "GET", {}, next)).text();
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&#60;img/);
});

test("a sandboxed session cannot open a port nothing listens on in its sandbox", async (t) => {
  const { propose, tap, proc, calls } = await boxed(t);
  const id = await propose();
  proc.stop();
  const body = await (await tap(id)).json();
  assert.equal(body.status, "Refused");
  assert.equal(calls().some((args) => args[0] === "forward"), false);
});

test("a hosted UI server opens no preview", async (t) => {
  const { propose, tap, ui } = await setup(t, { hosted: true });
  assert.equal((await tap(await propose())).status, 403);
  assert.equal((await ui.previews(new Request(origin + "/api/previews", { headers: SIGNED_IN }))).status, 403);
});
