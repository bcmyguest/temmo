import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { phone } from "../lib/phone.ts";
import { defaultWhich } from "../lib/setup.ts";
import { ORIGIN, harness, web } from "./helpers/phone-harness.mjs";

test("asks y/N on a terminal; n changes nothing", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const asked = phone([], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, stdin });
  assert.match(h.outText(), /Serve the UI to your tailnet\? \[y\/N\] /);
  stdin.write("n\n");
  assert.equal(await asked, 1);
  assert.match(h.outText(), /cancelled/);
  assert.equal(stdin.listenerCount("data"), 0);
  assert.equal(existsSync(h.defaultsFile), false);
});

test("yes on the terminal serves and stores", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const asked = phone([], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, stdin });
  stdin.write("y\n");
  assert.equal(await asked, 0);
  assert.equal(h.defaults().uiOrigin, ORIGIN);
});

test("EOF at the question answers no", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const asked = phone([], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, stdin });
  stdin.end();
  assert.equal(await asked, 1);
  assert.match(h.outText(), /cancelled/);
});

test("no terminal and no --yes changes nothing and exits 1", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  const stdin = new PassThrough();
  assert.equal(await phone([], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, stdin }), 1);
  assert.match(h.errText(), /no terminal/);
  assert.equal(existsSync(h.defaultsFile), false);
  assert.ok(!h.ts.calls().some((args) => args[0] === "serve" && args[1] !== "status"));
});

test("a lock held in this process makes phone return at once, changing nothing", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  // Hold defaults.json's lock the way lib/store.ts does: a fresh, un-stale directory at <file>.lock.
  mkdirSync(path.dirname(h.defaultsFile), { recursive: true });
  mkdirSync(`${h.defaultsFile}.lock`);
  const started = Date.now();
  const code = await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich });
  assert.equal(code, 1);
  assert.ok(Date.now() - started < 2000, "phone waited on a lock it must not wait for");
  assert.match(h.errText(), /busy/);
  // The tailscale reads happen before the lock; the command only fails to take the lock to write.
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
  ]);
  assert.equal(existsSync(h.defaultsFile), false);
});

test("a serve plan that changes while the operator decides stops the command", async (t) => {
  const h = harness(t);
  // First serve status read: nothing served; second (under the lock): temmo's own entry appeared.
  h.ts.set({ serveSeq: [{}, web({ "/": { Proxy: "http://127.0.0.1:18795" } })] });
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const asked = phone([], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, stdin });
  assert.match(h.outText(), /Serve the UI to your tailnet\? \[y\/N\] /);
  stdin.write("y\n");
  assert.equal(await asked, 1);
  assert.match(h.errText(), /the serve plan changed while you decided; nothing was changed/);
  assert.ok(!h.ts.calls().some((args) => args[0] === "serve" && args[1] !== "status"));
  assert.equal(existsSync(h.defaultsFile), false);
});
