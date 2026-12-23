// The free plan usage read: when it runs, what a failure does, and who asks for it. Fake time throughout.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readAccountUsage } from "../lib/account-usage.ts";
import { loadConfig } from "../lib/config.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { route } from "../runner/control.ts";
import { createUsagePoll, USAGE_PAUSE_MAX_MS, USAGE_POLL_MS } from "../runner/usage-poll.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

// web/server/ui.ts writes a keepalive to each open page this often.
const KEEPALIVE_MS = 25_000;
const report = (harness, percent = 40) => ({ harness, windows: [{ key: "five_hour", name: "5-hour", limit: "", percent, resetsAt: null }] });

function poll(read, { harnesses = ["claude"], idle = () => undefined } = {}) {
  const clock = { now: 1_000_000 }, calls = [], recorded = [], lines = [];
  const adapters = harnesses.map((harness) => ({ harness, accountUsage: async () => { calls.push(harness); return read(harness); } }));
  const usage = createUsagePoll({ adapters: new Map([...adapters, { harness: "pi" }].map((adapter) => [adapter.harness, adapter])), env: {}, idle, record: (value) => recorded.push(value), log: (line) => lines.push(line), now: () => clock.now });
  const after = (ms) => { clock.now += ms; return usage.refresh(); };
  return { usage, after, calls, recorded, lines };
}

test("each account is read at most every 2 minutes, and only when asked", async () => {
  const { after, calls, recorded } = poll((harness) => report(harness), { harnesses: ["claude", "codex"] });
  assert.equal(await after(0), true);
  assert.equal(await after(USAGE_POLL_MS - 1), false);
  assert.equal(await after(1), true);
  assert.deepEqual(calls, ["claude", "codex", "claude", "codex"]);
  assert.equal(recorded.length, 4);
});

test("requests during a read share it, and one harness is read at a time", async () => {
  let finish;
  const { usage, calls } = poll((harness) => new Promise((resolve) => { finish = () => resolve(report(harness)); }), { harnesses: ["claude", "codex"] });
  const first = usage.refresh(), second = usage.refresh();
  assert.equal(first, second);
  assert.deepEqual(calls, ["claude"]);
  finish();
  await until(() => calls.length === 2, "the second harness");
  finish();
  assert.equal(await first, true);
});

test("failures back off to 30 minutes, log once until a read works, and record nothing", async () => {
  let fail = true;
  const { after, calls, recorded, lines } = poll((harness) => { if (fail) throw new Error("no such method"); return report(harness); });
  await after(0);
  await after(2 * USAGE_POLL_MS - 1);
  assert.equal(calls.length, 1);
  await after(1);
  await after(4 * USAGE_POLL_MS);
  await after(8 * USAGE_POLL_MS);
  await after(USAGE_PAUSE_MAX_MS - 1);
  assert.equal(calls.length, 4);
  assert.deepEqual([recorded, lines], [[], ["claude: account usage read failed: no such method"]]);
  fail = false;
  assert.equal(await after(1), true);
  fail = true;
  await after(USAGE_POLL_MS);
  assert.equal(lines.length, 2, "a new failure after a good read is logged");
});

test("an account without a plan limit records nothing and is asked again in 30 minutes", async () => {
  const { after, calls, recorded, lines } = poll(() => null);
  assert.equal(await after(0), false);
  await after(USAGE_PAUSE_MAX_MS - 1);
  await after(1);
  assert.deepEqual([calls.length, recorded, lines], [2, [], []]);
});

test("an idle session answers first, and a new process after it fails", async () => {
  let asked = 0;
  const idle = () => ({ accountUsage: async () => { asked++; if (asked > 1) throw new Error("the session went away"); return report("claude", 41); } });
  const { after, calls, recorded } = poll((harness) => report(harness, 42), { idle });
  await after(0);
  await after(USAGE_POLL_MS);
  assert.deepEqual([asked, calls.length], [2, 0]);
  await after(2 * USAGE_POLL_MS);
  assert.deepEqual([asked, calls.length], [2, 1]);
  assert.deepEqual(recorded.map((value) => value.windows[0].percent), [41, 42]);
});

test("the control route records a reading in the state dir, through an idle session and not a running one", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake), url = new URL("http://x/v1/account-usage/refresh");
  const asked = [];
  const adapter = createFakeAdapter({ harness: "claude" }), open = adapter.open;
  adapter.accountUsage = async () => { asked.push("probe"); return report("claude", 36); };
  adapter.open = async (options, context) => Object.assign(await open(options, context), { accountUsage: async () => { asked.push("session"); return report("claude", 37); } });
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(async () => { await runner.stop(); await fake.close(); });
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "plain", place: "folder" });
  await until(() => runner.get(session).status === "idle", "the first turn to finish");
  assert.deepEqual(await route(runner, "POST", url, {}), [200, { recorded: true }]);
  assert.equal(readAccountUsage(ctx.cfg.stateDir).claude[0].percent, 37);
  assert.deepEqual(asked, ["session"]);
  assert.deepEqual(await route(runner, "POST", url, {}), [200, { recorded: false }]);
  await assert.rejects(() => route(runner, "GET", url, {}), /Method not allowed/);
});

async function openPage(t, query, options = {}) {
  const fake = await startFakeNtfy();
  const env = peerEnv(fake, { peer: "operator", TEMMO_PEERS: "claude", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = loadConfig(env), calls = [];
  const ui = createUi({ cfg, env, runner: () => ({ refreshUsage: async () => { calls.push(1); return options.answer?.() ?? { status: 200, body: { recorded: false } }; } }), ...options.ui });
  const stop = new AbortController();
  t.after(async () => { stop.abort(); await ui.close(); await fake.close(); });
  const response = ui.events(new Request(`http://127.0.0.1:8798/api/events?${query}`, { signal: stop.signal }));
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  let text = "";
  const drain = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += Buffer.from(value).toString(); } })().catch(() => {});
  return { calls, text: () => text, drain };
}

test("an open Home asks the runner to read the plans at load and each keepalive, and a failed request leaves it working", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const page = await openPage(t, "view=home", { answer: () => { throw new Error("no socket"); } });
  await until(() => page.calls.length && page.text().includes("data:"), "the request and Home's first push");
  assert.equal(page.calls.length, 1);
  t.mock.timers.tick(KEEPALIVE_MS);
  assert.equal(page.calls.length, 2);
});

test("a chat page and a hosted server ask for no reading", async (t) => {
  const chat = await openPage(t, "harness=claude&session=");
  await until(() => chat.text().includes("data:"), "the chat's first push");
  const hosted = await openPage(t, "view=home", { ui: { hosted: true, auth: { user: () => ({ login: "op" }) } } });
  await until(() => hosted.text().includes("data:"), "the hosted Home's first push");
  assert.deepEqual([chat.calls.length, hosted.calls.length], [0, 0]);
});
