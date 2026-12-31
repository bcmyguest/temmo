// The limitAction setting: how defaults.json is read and written, and what the Settings API answers.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ConcurrencyWriteError, limitAction, writeLimitAction } from "../lib/concurrency.ts";
import { limitActionApi } from "../web/server/limit-action-api.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const origin = "http://127.0.0.1:8796";

// A scratch home with a defaults.json holding the given keys, on its own config dir.
async function setup(t, keys = { limitFallback: "cursor:deepseek" }) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-limit-action-");
  const dir = join(home, ".config", "temmo");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "defaults.json");
  writeFileSync(file, JSON.stringify(keys) + "\n");
  const env = peerEnv(fake, { peer: "alice", HOME: home, XDG_CONFIG_HOME: join(home, ".config") });
  return { env, file, stored: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("the reader takes wait only from the exact value, and anything else is replace", async (t) => {
  const { env, file } = await setup(t);
  const read = (keys) => { writeFileSync(file, JSON.stringify(keys) + "\n"); return limitAction(env); };
  assert.equal(read({}), "replace");
  assert.equal(read({ limitAction: "wait" }), "wait");
  assert.equal(read({ limitAction: "replace" }), "replace");
  assert.equal(read({ limitAction: "Wait" }), "replace");
  assert.equal(read({ limitAction: 42 }), "replace");
  assert.equal(read({ limitAction: null }), "replace");
  writeFileSync(file, "not json");
  assert.equal(limitAction(env), "replace", "an unreadable file reads the default");
});

test("the writer replaces only the limitAction key and backs the old file up", async (t) => {
  const { env, file, stored } = await setup(t);
  const before = readFileSync(file, "utf8");
  const written = writeLimitAction("wait", env);
  assert.deepEqual(stored(), { limitFallback: "cursor:deepseek", limitAction: "wait" });
  assert.equal(written.file, file);
  assert.ok(written.backup && written.backup !== file, "the old file is backed up");
  assert.equal(readFileSync(written.backup, "utf8"), before);
  assert.equal(limitAction(env), "wait", "the reader sees what the writer stored");
});

test("the writer refuses anything but replace or wait and leaves the file as it was", async (t) => {
  const { env, file, stored } = await setup(t);
  for (const bad of ["nope", "WAIT", 42, null, undefined, ["wait"]]) {
    assert.throws(() => writeLimitAction(bad, env), (error) => error instanceof ConcurrencyWriteError && error.status === 400, `refuses ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(stored(), { limitFallback: "cursor:deepseek" }, "the file was never touched");
});

test("a missing defaults.json is created without a backup", async (t) => {
  const { env, file } = await setup(t);
  rmSync(file);
  const written = writeLimitAction("wait", env);
  assert.equal(written.backup, null);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { limitAction: "wait" });
});

const ask = (env, method, body, headers = {}) =>
  limitActionApi(new Request(`${origin}/api/limit-action`, { method, headers: { origin, ...headers, ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) }), env);

test("GET answers the setting and PUT stores it", async (t) => {
  const { env, stored } = await setup(t);
  const got = await ask(env, "GET");
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), { limitAction: "replace" });
  const put = await ask(env, "PUT", { limitAction: "wait" });
  assert.equal(put.status, 200);
  const body = await put.json();
  assert.equal(body.limitAction, "wait");
  assert.ok(body.backup, "the answer names the backup");
  assert.equal(stored().limitAction, "wait");
  assert.equal(limitAction(env), "wait");
});

test("the API refuses a foreign origin, a bad value and another method", async (t) => {
  const { env, stored } = await setup(t);
  assert.equal((await ask(env, "PUT", { limitAction: "wait" }, { origin: "http://evil.example" })).status, 403);
  const bad = await ask(env, "PUT", { limitAction: 42 });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /limitAction/);
  assert.equal(stored().limitAction, undefined, "the refused write changed nothing");
  assert.equal((await ask(env, "DELETE")).status, 405);
});

test("a GET without an Origin header answers, and a cross-origin PUT is still refused", async (t) => {
  const { env, stored } = await setup(t);
  const got = await limitActionApi(new Request(`${origin}/api/limit-action`, { method: "GET" }), env);
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), { limitAction: "replace" });
  const put = await ask(env, "PUT", { limitAction: "wait" }, { origin: "http://evil.example" });
  assert.equal(put.status, 403);
  assert.equal(stored().limitAction, undefined, "the refused write changed nothing");
});
