// Plan usage per account and window: what Claude and Codex report, the runner's record of it, and the bars Home draws.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { EventType } from "@ag-ui/core";
import { claudeUsage, codexUsage, readAccountUsage, recordAccountUsage, usageWarnPercent } from "../lib/account-usage.ts";
import { createClaudeAdapter } from "../runner/adapters/claude.ts";
import codexAdapter, { APP_SERVER_ARGS } from "../runner/adapters/codex.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { ACCOUNT_USAGE, eventProblem, permissionSettings } from "../runner/contract.ts";
import { STALE_MS, span, usageView } from "../web/lib/usage-view.js";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE_CODEX = fileURLToPath(new URL("./helpers/fake-codex-rate-limits.mjs", import.meta.url));
const NOW = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;
const at = (ms) => Math.floor(ms / 1000);
const context = () => {
  const events = [];
  return { events, ctx: { emit: (event) => events.push(event), log: () => {}, signal: new AbortController().signal } };
};
const reports = (events) => events.filter((e) => e.type === EventType.CUSTOM && e.name === ACCOUNT_USAGE);

test("Claude: the event's window, or every unified window, as percent; no utilization is no report", () => {
  assert.deepEqual(claudeUsage({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.5, resetsAt: 1_893_113_200 }),
    { harness: "claude", windows: [{ key: "seven_day", name: "weekly", percent: 50, resetsAt: 1_893_113_200_000 }] });
  const unified = claudeUsage({ status: "allowed", rateLimitType: "five_hour", utilization: 0.25, unifiedWindows: {
    five_hour: { utilization: 0.25, resetsAt: 1_893_113_200 }, seven_day: { utilization: 0.75, resetsAt: 1_893_200_000 }, seven_day_overage_included: null } });
  assert.deepEqual(unified.windows.map(({ key, percent }) => [key, percent]), [["five_hour", 25], ["seven_day", 75]]);
  assert.equal(claudeUsage({ status: "allowed", rateLimitType: "five_hour" }), null);
  assert.equal(claudeUsage(undefined), null);
});

test("Codex: each window is named by its length and by a second limit's name, never by an address", () => {
  const primary = { usedPercent: 91, windowDurationMins: 43_200, resetsAt: 1_893_113_200 };
  assert.deepEqual(codexUsage({ limitId: "codex", limitName: null, primary, secondary: null }),
    { harness: "codex", windows: [{ key: "codex:primary", name: "30-day", percent: 91, resetsAt: 1_893_113_200_000 }] });
  const names = (snapshot) => codexUsage(snapshot).windows.map(({ name }) => name);
  assert.deepEqual(names({ limitId: "codex", primary: { ...primary, windowDurationMins: 300 }, secondary: { ...primary, windowDurationMins: 10_080 } }), ["5-hour", "weekly"]);
  assert.deepEqual(names({ limitId: "spark", limitName: "Spark", primary }), ["30-day Spark"]);
  assert.deepEqual(names({ limitId: "x", limitName: "someone@example.invalid", primary }), ["30-day"]);
  assert.equal(codexUsage({ limitId: "premium", primary: null, secondary: null }), null);
});

test("the store keeps the latest reading per window, merges a sparse update and drops a window past its reset", (t) => {
  const dir = tempDir(t, "temmo-usage-");
  const report = (percent, resetsAt, name = "5-hour") => ({ harness: "codex", windows: [{ key: "codex:primary", name, percent, resetsAt }] });
  recordAccountUsage(dir, { harness: "claude", windows: [{ key: "seven_day", name: "weekly", percent: 10, resetsAt: NOW + 48 * HOUR }] }, NOW);
  recordAccountUsage(dir, report(40, NOW + HOUR), NOW);
  recordAccountUsage(dir, report(42, null, null), NOW + 1000);
  assert.deepEqual(readAccountUsage(dir, NOW + 1000), {
    claude: [{ key: "seven_day", name: "weekly", percent: 10, resetsAt: NOW + 48 * HOUR, at: NOW }],
    codex: [{ key: "codex:primary", name: "5-hour", percent: 42, resetsAt: NOW + HOUR, at: NOW + 1000 }],
  });
  assert.deepEqual(readAccountUsage(dir, NOW + 2 * HOUR).codex, []);
  // A late report of a window that already reset does not bring it back.
  recordAccountUsage(dir, report(99, NOW + HOUR), NOW + 2 * HOUR);
  assert.deepEqual(readAccountUsage(dir, NOW + 2 * HOUR).codex, []);
  // An old reset is not carried into a new window's sparse report.
  recordAccountUsage(dir, report(3, null, null), NOW + 2 * HOUR);
  assert.equal(readAccountUsage(dir, NOW + 2 * HOUR).codex[0].resetsAt, null);
});

test("an unchanged reading refreshes its age at most once a minute", (t) => {
  const dir = tempDir(t, "temmo-usage-");
  const report = { harness: "claude", windows: [{ key: "five_hour", name: "5-hour", percent: 40, resetsAt: NOW + HOUR }] };
  const age = (now) => { recordAccountUsage(dir, report, now); return readAccountUsage(dir, now).claude[0].at; };
  assert.equal(age(NOW), NOW);
  assert.equal(age(NOW + 30_000), NOW);
  assert.equal(age(NOW + 60_000), NOW + 60_000);
});

test("the warning threshold comes from defaults.json, 90 when absent or out of range", (t) => {
  const home = tempDir(t, "temmo-usage-"), env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  const set = (value) => { writeFileSync(join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ usageWarnPercent: value })); return usageWarnPercent(env); };
  assert.equal(usageWarnPercent(env), 90);
  assert.equal(set(75), 75);
  for (const bad of [0, 101, "80", null]) assert.equal(set(bad), 90);
});

test("Home draws a bar per open window, marks an old one stale with its age, and names a harness with no report", () => {
  const window = { key: "five_hour", name: "5-hour", percent: 40, resetsAt: NOW + 2 * HOUR + 5 * 60_000, at: NOW };
  const view = (windows, now = NOW) => usageView({ warnPercent: 90, harnesses: [{ harness: "claude", windows }, { harness: "opencode", windows: [] }] }, now);
  assert.deepEqual(view([window]), { silent: ["OpenCode"], bars: [
    { id: "claude:five_hour", title: "Claude Code 5-hour", percent: 40, fill: 40, reset: "resets in 2 h 5 min", stale: "", warn: false }] });
  assert.equal(view([window], NOW + STALE_MS + 60_000).bars[0].stale, "stale, read 31 min ago");
  assert.deepEqual(view([window], window.resetsAt), { bars: [], silent: ["Claude Code", "OpenCode"] });
  assert.equal(view([{ ...window, resetsAt: null }]).bars[0].reset, "no reset time reported");
  assert.equal(view([{ ...window, percent: 104 }]).bars[0].fill, 100);
  assert.deepEqual(usageView(undefined, NOW), { bars: [], silent: [] });
});

test("the warning starts at the threshold, and an old reading with no reset does not raise it", () => {
  const warn = (window, now = NOW) => usageView({ warnPercent: 90, harnesses: [{ harness: "codex", windows: [{ key: "k", name: "weekly", at: NOW, resetsAt: NOW + 48 * HOUR, ...window }] }] }, now).bars[0].warn;
  assert.equal(warn({ percent: 89.9 }), false);
  assert.equal(warn({ percent: 90 }), true);
  assert.equal(warn({ percent: 95 }, NOW + HOUR), true);
  assert.equal(warn({ percent: 95, resetsAt: null }), true);
  assert.equal(warn({ percent: 95, resetsAt: null }, NOW + HOUR), false);
});

test("a duration rounds up to the minute and shows two units", () => {
  assert.deepEqual([1, 4 * 60_000, 59.5 * 60_000, 2 * HOUR, 24 * HOUR, 76 * HOUR].map(span), ["1 min", "4 min", "1 h 0 min", "2 h 0 min", "1 d 0 h", "3 d 4 h"]);
});

test("the Claude adapter reports usage from an allowed rate_limit_event", async () => {
  const { events, ctx } = context();
  const query = () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: 1_893_113_200 } };
      yield { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour" } };
    },
    async initializationResult() { return { models: [], commands: [] }; }, async interrupt() {}, async setPermissionMode() {}, close() {},
  });
  await createClaudeAdapter({ query }).open({ project: "demo", cwd: "/tmp/demo", permissionMode: "auto", permission: { permissionMode: "auto" }, place: "folder", env: { PATH: "/usr/bin" } }, ctx);
  await until(() => reports(events).length, "Claude usage");
  assert.equal(reports(events).length, 1);
  assert.equal(eventProblem(reports(events)[0]), null);
  assert.equal(reports(events)[0].value.windows[0].percent, 50);
});

test("the Codex adapter reports the account notification once, though it names no thread", async (t) => {
  const { events, ctx } = context();
  const params = { rateLimits: { limitId: "codex", limitName: null, primary: { usedPercent: 91, windowDurationMins: 300, resetsAt: 1_893_113_200 }, secondary: null, planType: "pro" } };
  const adapter = codexAdapter({ command: { file: process.execPath, args: [FAKE_CODEX, ...APP_SERVER_ARGS], version: [FAKE_CODEX, "--version"] } });
  t.after(() => adapter.shutdown());
  const env = { PATH: process.env.PATH, FAKE_CODEX_LOG: join(tempDir(t, "codex-limits-"), "fake.log"), FAKE_CODEX_RATE_LIMITS: JSON.stringify([params, { rateLimits: { limitId: "codex", primary: null, secondary: null } }]) };
  const options = { project: "p", cwd: "/tmp", place: "folder", permissionMode: "auto", permission: permissionSettings("codex", "auto", "folder").settings, env };
  const first = await adapter.open(options, ctx);
  await adapter.open(options, ctx);
  await first.send({ text: "hello" });
  await until(() => events.some((e) => e.type === EventType.RUN_FINISHED) && reports(events).length, "Codex usage");
  assert.deepEqual(reports(events).map((e) => e.value), [{ harness: "codex", windows: [{ key: "codex:primary", name: "5-hour", percent: 91, resetsAt: 1_893_113_200_000 }] }]);
  assert.equal(eventProblem(reports(events)[0]), null);
});

test("the runner records a report and publishes none of it", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "claude" }), open = adapter.open;
  const value = { harness: "claude", windows: [{ key: "five_hour", name: "5-hour", percent: 61, resetsAt: Date.now() + HOUR }] };
  adapter.open = (options, context) => open(options, { ...context, emit(event) {
    if (event.type === EventType.RUN_FINISHED) context.emit({ type: EventType.CUSTOM, name: ACCOUNT_USAGE, value });
    context.emit(event);
  } });
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(async () => { await runner.stop(); await fake.close(); });
  await runner.boot();
  await runner.start({ project: "demo", harness: "claude", prompt: "plain", place: "folder" });
  await until(() => readAccountUsage(ctx.cfg.stateDir).claude, "recorded usage");
  assert.equal(readAccountUsage(ctx.cfg.stateDir).claude[0].percent, 61);
  assert.ok(!JSON.stringify(fake.state.publishes).includes("account-usage"));
});

test("a report with no window or a bad percent is an invalid event", () => {
  const problem = (value) => eventProblem({ type: EventType.CUSTOM, name: ACCOUNT_USAGE, value });
  assert.equal(problem({ harness: "codex", windows: [{ key: "k", name: null, percent: 1, resetsAt: null }] }), null);
  for (const value of [{}, { harness: "codex", windows: [] }, { harness: "codex", windows: [{ key: "k", percent: "1" }] }, { harness: "", windows: [{ key: "k", percent: 1 }] }]) {
    assert.equal(problem(value), "invalid account usage");
  }
});
