// A Stop over a long landing: the operator reads that nothing was stopped, on the CLI and in the app.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { runCli } from "../lib/cli.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const LABEL = sessionLabel("6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b");
const ADDRESS = `claude#${LABEL}`;
const LANDING = { status: "landing", detail: `${ADDRESS} has been landing its turn for 6 minutes; there is no turn to stop.` };

// A runner that answers every request with the landing.
async function lab(t) {
  const socket = path.join(tempDir(t, "interrupt-landing-"), "runner.sock");
  const server = http.createServer((_req, res) => { res.writeHead(202, { "content-type": "application/json" }); res.end(JSON.stringify(LANDING)); });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = { ...peerEnv(fake, { peer: "operator", TEMMO_PEERS: "operator,claude" }), TEMMO_RUNNER_SOCKET: socket };
  const cfg = loadConfig(env);
  writeOwned(cfg, { v: 1, label: LABEL, address: ADDRESS, status: "running", harness: "claude", project: cfg.project, cwd: "/tmp", createdAt: Date.now() });
  return { env, cfg };
}

test("the CLI says why a landing was not stopped, and fails", async (t) => {
  const { env } = await lab(t);
  const out = [];
  const stream = { write: (s) => out.push(s) };
  assert.equal(await runCli(["interrupt", ADDRESS], { env, stdout: stream, stderr: stream }), 1);
  assert.deepEqual(out, [`unsupported\t${LANDING.detail}\n`]);
});

test("the app says why a landing was not stopped", async (t) => {
  const { env, cfg } = await lab(t);
  const ui = createUi({ cfg, env });
  t.after(() => ui.close());
  const res = await ui.handle(new Request(`${base}/api/interrupt`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: ADDRESS }),
  }), "interrupt");
  assert.deepEqual([res.status, await res.json()], [200, { status: "Not stopped", detail: LANDING.detail }]);
});
