// One `openshell sandbox exec` takes 4 MiB of stdin in its life. A chat longer than that must go on: every message
// reaches the harness exactly once, or its sender is told.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPiAdapter } from "../runner/adapters/pi.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi.mjs", import.meta.url));
const LIMITED = fileURLToPath(new URL("./helpers/limited-exec.mjs", import.meta.url));
// A control character is six bytes in JSON, so a longest message carries 96 KB and about 44 of them pass 4 MiB.
const FILLER = "\u0001".repeat(15_900);
const TURNS = 50;

// A runner whose pi sessions run behind the limited exec client; `log` reads what every pi process received.
async function boxedPi(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  gitRepo(ctx.root);
  const logFile = path.join(ctx.home, "pi.log");
  const closes = [];
  const sandbox = {
    openshell: "openshell",
    open: async () => ({
      name: "aic-pi-demo", workdir: "/sandbox/work/x",
      argv: (args, vars) => [process.execPath, LIMITED, "/usr/bin/env", ...Object.entries({ ...vars, FAKE_PI_LOG: logFile }).map(([k, v]) => `${k}=${v}`), process.execPath, FAKE_PI, ...args],
      syncBack: async () => true, fetchOrigin: async () => null,
      close: async (_log, opts) => { closes.push(opts?.keepWork === true); return true; },
    }),
    restore() {}, suspend() {}, release: async () => true,
  };
  const pi = createPiAdapter({ env: { PATH: process.env.PATH, HOME: ctx.home }, stateDir: ctx.home, bin: FAKE_PI, sandbox });
  // The live handle, so a test can write a frame the runner did not send.
  const live = {};
  const adapter = { ...pi, open: async (...args) => (live.handle = await pi.open(...args)), resume: async (...args) => (live.handle = await pi.resume(...args)) };
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(() => runner.stop());
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "pi", prompt: "first", place: "openshell" });
  const log = () => readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const idle = () => until(() => runner.get(session).status === "idle" && !runner.get(session).run, "the session idle", 10_000);
  await until(() => log().some((f) => f.type === "prompt"), "the first prompt", 10_000);
  await idle();
  return { runner, session, log, idle, closes, fake, live };
}

test("a chat past 4 MiB reopens its harness between turns and every message arrives once", { timeout: 120_000 }, async (t) => {
  const { runner, session, log, idle, closes } = await boxedPi(t);
  const seen = (n) => log().filter((f) => f.type === "prompt" && f.message.includes(`msg-${n}-end`)).length;
  for (let n = 0; n < TURNS; n += 1) {
    await runner.send(session, { text: `${FILLER} msg-${n}-end` });
    await until(() => seen(n) > 0, `message ${n} at the harness`, 10_000);
    await idle();
  }
  assert.deepEqual(Array.from({ length: TURNS }, (_, n) => seen(n)), Array(TURNS).fill(1));
  const starts = log().filter((f) => f.argv);
  assert.equal(starts.length, 2, "one reopen");
  assert.ok(starts[1].argv.includes("--session"), "the reopen resumes the conversation");
  assert.deepEqual(closes, [true], "the sandbox copy stays for the reopened session");
});

// What pi writes for a frame of about `bytes`: set_model stands in for a turn's approval answers.
const frame = (live, bytes) => live.handle.setModel(`x/${"m".repeat(bytes)}`);
const prompts = (log, text) => log().filter((f) => f.type === "prompt" && f.message.includes(text)).length;

test("a turn whose own traffic passes 4 MiB says so and goes on by itself, without a restart", { timeout: 60_000 }, async (t) => {
  const { runner, session, log, idle, fake, live } = await boxedPi(t);
  await runner.send(session, { text: "hang here" });
  await until(() => prompts(log, "hang here") === 1, "the long turn", 10_000);
  await assert.rejects(frame(live, 4 * 1024 * 1024));
  await until(() => prompts(log, "Check what you already did") === 1, "the resumed turn", 10_000);
  await idle();
  assert.equal(log().filter((f) => f.argv).length, 2, "one reopen");
  assert.equal(prompts(log, "hang here"), 1, "the input is not sent again");
  assert.ok(!runner.get(session).down, "the session is not offline");
  assert.ok(fake.state.publishes.some((p) => p.message.includes("used up the 4 MiB of input")), "the notice");
});

test("a message added to a turn with no stdin left waits for the next turn", { timeout: 60_000 }, async (t) => {
  const { runner, session, log, live, closes } = await boxedPi(t);
  await runner.send(session, { text: "hang here" });
  await until(() => prompts(log, "hang here") === 1, "the long turn", 10_000);
  await frame(live, 4 * 1024 * 1024 - 10_000);
  const { status } = await runner.send(session, { text: "added late", steer: true });
  assert.equal(status, "queued");
  await runner.interrupt(session);
  await until(() => prompts(log, "added late") === 1, "the queued message", 10_000);
  assert.equal(log().filter((f) => f.type === "steer").length, 0);
  assert.deepEqual(closes, [true]);
});

test("queued messages that merge past the limit are refused with a plain error, and the session goes on", { timeout: 60_000 }, async (t) => {
  const { runner, session, log, idle, fake } = await boxedPi(t);
  await runner.send(session, { text: "hang here" });
  await until(() => prompts(log, "hang here") === 1, "the long turn", 10_000);
  for (let n = 0; n < TURNS; n += 1) await runner.send(session, { text: `${FILLER} msg-${n}-end` });
  await runner.interrupt(session);
  await until(() => fake.state.publishes.some((p) => /input not delivered: the message is too large/.test(p.message)), "the refusal", 10_000);
  await idle();
  assert.equal(prompts(log, "msg-"), 0);
  await runner.send(session, { text: "short again" });
  await until(() => prompts(log, "short again") === 1, "the next message", 10_000);
});
