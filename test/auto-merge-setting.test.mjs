// The operator's auto-merge switch: where it is stored, what wins, and who may flip it.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { FORGE_FLAG, forgeEnabled } from "../lib/forge.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const origin = "https://ui.example.test";
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };

async function setup(t, { flag, ...options } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-auto-merge-");
  const file = join(home, ".config", "temmo", "defaults.json");
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(file, JSON.stringify({ autoDeploy: true }));
  const env = { ...peerEnv(fake, { peer: "operator" }), HOME: home, XDG_CONFIG_HOME: join(home, ".config"), ...(flag === undefined ? {} : { [FORGE_FLAG]: flag }) };
  const ui = createUi({ cfg: loadConfig(env), allowedOrigin: origin, env, auth, prFlow: { flow: async () => ({ prs: [], repos: [] }) }, ...options });
  t.after(() => ui.close());
  const send = async (method, body, headers = {}) => {
    const response = await ui.autoMerge(new Request(origin + "/api/auto-merge", { method, headers: { origin, "content-type": "application/json", "x-test-login": "op", ...headers }, ...(body && { body: JSON.stringify(body) }) }));
    return { status: response.status, body: await response.json() };
  };
  const listed = async () => (await (await ui.prFlow(new Request(origin + "/api/pr-flow", { headers: { "x-test-login": "op" } }))).json()).enabled;
  return { env, send, listed, stored: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("the switch starts off, whatever auto-deploy says, and takes effect without a restart", async (t) => {
  const { env, send, listed, stored } = await setup(t);
  assert.deepEqual((await send("GET")).body, { autoMerge: false, fixed: false });
  assert.equal(await listed(), false);
  assert.deepEqual(await send("PUT", { autoMerge: true }), { status: 200, body: { autoMerge: true, fixed: false } });
  assert.deepEqual(stored(), { autoDeploy: true, autoMerge: true });
  assert.deepEqual([await listed(), forgeEnabled(env)], [true, true]);
  assert.equal((await send("PUT", { autoMerge: false })).body.autoMerge, false);
  assert.equal(await listed(), false);
});

test("the environment variable wins over the switch, and the switch then refuses", async (t) => {
  const on = await setup(t, { flag: "1" });
  assert.deepEqual((await on.send("GET")).body, { autoMerge: true, fixed: true });
  const refused = await on.send("PUT", { autoMerge: false });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /TEMMO_FORGE_AUTO_MERGE/);
  assert.deepEqual(on.stored(), { autoDeploy: true });
  const empty = await setup(t, { flag: "" });
  await empty.send("PUT", { autoMerge: true });
  assert.deepEqual([forgeEnabled(empty.env), forgeEnabled({ ...empty.env, [FORGE_FLAG]: "0" })], [true, false], "an empty value is unset");
});

test("only a signed-in operator on the app's own origin may flip it", async (t) => {
  const { send, stored } = await setup(t);
  assert.equal((await send("PUT", { autoMerge: true }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await send("PUT", { autoMerge: true }, { "content-type": "text/plain" })).status, 415);
  assert.equal((await send("PUT", { autoMerge: "yes" })).status, 400);
  assert.equal((await send("POST", { autoMerge: true })).status, 405);
  const out = await setup(t, { auth: { user: () => null } });
  assert.equal((await out.send("PUT", { autoMerge: true })).status, 401);
  assert.equal((await (await setup(t, { hosted: true })).send("GET")).status, 403);
  assert.deepEqual([stored(), out.stored()], [{ autoDeploy: true }, { autoDeploy: true }]);
});
