// A loopback model is probed after 3 silent minutes, and Check again re-probes a session marked offline.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";

const MINUTE = 60_000;

async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// A session of `harness` hung in its turn, beside a model server that answers while `server.up`.
async function hung(t, harness = "opencode") {
  const server = { up: false, probes: 0 };
  const http = createServer((req, res) => { server.probes += 1; if (server.hang) return; res.statusCode = server.up ? 200 : 503; res.end("{}"); });
  await new Promise((done) => http.listen(0, "127.0.0.1", done));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-stall-check-");
  const root = path.join(home, "demo");
  const config = path.join(home, ".config");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(config, "temmo"), { recursive: true });
  mkdirSync(path.join(config, "opencode"));
  writeFileSync(path.join(config, "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  writeFileSync(path.join(config, "opencode", "opencode.json"), JSON.stringify({ provider: { box: { options: { baseURL: `http://127.0.0.1:${http.address().port}/v1` } } } }));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: config, TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: `${harness},operator,runner`,
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  const clock = { at: 1_000_000 };
  const runner = createRunner({
    projects: [cfg], adapters: new Map([[harness, createFakeAdapter({ harness, capabilities: { places: ["folder"] } })]]),
    durable: openDurable(path.join(home, "state", "runner.db")), env, startGapMs: 0, watch: false, now: () => clock.at, modelProbeMs: 1000,
  });
  await runner.boot();
  t.after(() => runner.stop());
  const { session } = await runner.start({ project: "demo", harness, ...(harness === "opencode" ? { model: "box/m" } : {}), prompt: "hang please", place: "folder" });
  await until(() => fake.state.publishes.some((p) => p.message.includes("RUN_STARTED")), "turn to start");
  const notices = () => fake.state.publishes.filter((p) => p.message.includes("has had no activity for")).map((p) => p.message);
  return { runner, session, server, clock, notices, down: () => readOwned(cfg, session.split("#")[1]).down };
}

test("a loopback model that fails its probe is reported after 3 minutes, once", async (t) => {
  const { session, runner, server, clock, notices, down } = await hung(t);
  clock.at += 3 * MINUTE - 1;
  await runner.pump();
  assert.equal(server.probes, 0);
  clock.at += 2;
  await runner.pump();
  await until(() => notices().length, "the early notice");
  assert.match(notices()[0], new RegExp(`^${session} has had no activity for 3 minutes; its model box/m returned HTTP 503`));
  assert.equal(down().reason, "model box/m returned HTTP 503 to a test prompt");
  clock.at += 30 * MINUTE;
  await runner.pump();
  assert.equal(server.probes, 1);
  assert.equal(notices().length, 1);
});

test("an answering loopback model stays quiet until the usual limit", async (t) => {
  const { runner, server, clock, notices, down } = await hung(t);
  server.up = true;
  clock.at += 3 * MINUTE + 1;
  await runner.pump();
  await until(() => server.probes === 1, "the probe");
  clock.at += MINUTE;
  await runner.pump();
  assert.equal(server.probes, 1, "one early probe per silence");
  assert.equal(down(), undefined);
  assert.equal(notices().length, 0);
  clock.at += 26 * MINUTE;
  await runner.pump();
  await until(() => notices().length, "the usual notice");
  assert.match(notices()[0], /its turn may be stalled/);
});

test("a hosted session keeps the 30-minute limit, and a check reports the silence", async (t) => {
  const { runner, session, server, clock, notices, down } = await hung(t, "codex");
  clock.at += 30 * MINUTE;
  await runner.pump();
  assert.equal(down(), undefined);
  assert.deepEqual(await runner.check(session), { status: "online" });
  clock.at += 1;
  await runner.pump();
  await until(() => notices().length, "the notice");
  clock.at += 5 * MINUTE;
  const checked = await runner.check(session);
  assert.equal(checked.status, "offline");
  assert.equal(checked.detail, "no harness activity for 35 minutes");
  assert.equal(down().reason, "no harness activity for 35 minutes");
  assert.equal(server.probes, 0, "no hosted model is called");
});

test("a check puts the session back to work once its model answers, and the watch starts over", async (t) => {
  const { runner, session, server, clock, notices, down } = await hung(t);
  clock.at += 3 * MINUTE + 1;
  await runner.pump();
  await until(() => notices().length, "the early notice");
  assert.equal((await runner.check(session)).status, "offline");
  assert.ok(down(), "a model that still fails stays offline");
  server.up = true;
  assert.deepEqual(await runner.check(session), { status: "online", detail: "model box/m answers again" });
  assert.equal(down(), undefined);
  assert.equal(runner.get(session).status, "running");
  server.up = false;
  clock.at += 2 * MINUTE;
  await runner.pump();
  assert.equal(notices().length, 1, "the silence counts from the check");
  clock.at += 2 * MINUTE;
  await runner.pump();
  await until(() => notices().length === 2, "a second notice");
});

test("a loopback model that only runs out of time is reported as busy, not offline, until the usual limit", async (t) => {
  const { runner, session, server, clock, notices, down } = await hung(t);
  server.hang = true;
  clock.at += 3 * MINUTE + 1;
  await runner.pump();
  await until(() => notices().length, "the early notice");
  assert.match(notices()[0], /its model box\/m did not answer a test prompt within 1 s and may be busy/);
  assert.equal(down(), undefined);
  await runner.pump();
  assert.equal(server.probes, 1, "one early probe per silence");
  clock.at += 27 * MINUTE;
  await runner.pump();
  await until(() => notices().length === 2, "the usual notice");
  assert.ok(down());
  assert.equal((await runner.check(session)).status, "offline");
});

test("a check whose test prompt times out says the model may be busy and keeps the first reason", async (t) => {
  const { runner, session, server, clock, notices, down } = await hung(t);
  clock.at += 3 * MINUTE + 1;
  await runner.pump();
  await until(() => notices().length, "the early notice");
  const { reason } = down();
  server.hang = true;
  const checked = await runner.check(session);
  assert.equal(checked.status, "offline");
  assert.match(checked.detail, /did not answer a test prompt within 1 s and may be busy$/);
  assert.equal(down().reason, reason);
});
