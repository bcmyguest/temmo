// A stalled turn on a local model says whether the model server answers; hosted models are never called.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { localModel, modelProblem } from "../runner/model-health.ts";
import { tempDir } from "./helpers/tmp.mjs";

async function server(t, handler) {
  const http = createServer(handler);
  await new Promise(done => http.listen(0, "127.0.0.1", done));
  t.after(() => { http.closeAllConnections(); http.close(); });
  return `http://127.0.0.1:${http.address().port}/v1`;
}

test("localModel resolves a loopback provider and nothing else", t => {
  const home = tempDir(t, "temmo-model-health-");
  mkdirSync(join(home, "opencode"));
  writeFileSync(join(home, "opencode", "opencode.json"), JSON.stringify({ provider: {
    box: { options: { baseURL: "http://127.0.0.1:13305/api/v1/", apiKey: "{env:KEY}" } }, cloud: { options: { baseURL: "https://api.example.com/v1" } }, bare: {},
  } }));
  const env = { XDG_CONFIG_HOME: home };
  assert.deepEqual(localModel(env, "opencode", "box/org/m"), { url: "http://127.0.0.1:13305/api/v1/chat/completions", model: "org/m" });
  for (const model of ["cloud/m", "bare/m", "missing/m", "m", undefined]) assert.equal(localModel(env, "opencode", model), null);
  assert.equal(localModel(env, "claude", "box/m"), null);
});

test("modelProblem names a hang, an error and a dead port, and passes an answer", async t => {
  const ok = await server(t, (req, res) => res.end("{}"));
  const broken = await server(t, (req, res) => { res.statusCode = 500; res.end(); });
  const hung = await server(t, () => {});
  const ask = (base, ms = 5000) => modelProblem({ url: base + "/chat/completions", model: "m" }, ms);
  assert.equal(await ask(ok), null);
  assert.equal(await ask(broken), "returned HTTP 500 to a test prompt");
  assert.equal(await ask(hung, 1000), "did not answer a test prompt within 1 s");
  assert.equal(await ask("http://127.0.0.1:1"), "refused the connection");
});
