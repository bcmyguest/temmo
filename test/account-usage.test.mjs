// Plan usage per account and window: what Claude and Codex report, the runner's record of it, and the bars Home draws.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createRunner } from "../runner/runner.ts";
import { openDurable } from "../lib/durable.ts";
import { EventType } from "@ag-ui/core";
import { claudePlanUsage, claudeUsage, codexPlanUsage, codexUsage, readAccountUsage, recordAccountUsage, usageWarnPercent } from "../lib/account-usage.ts";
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

const RESET = NOW + 3 * HOUR;
const claude = (info) => claudeUsage(info, NOW)?.windows ?? null;
const codex = (snapshot) => codexUsage(snapshot, NOW)?.windows ?? null;

test("Claude: the event's window, or every unified window, as percent; no utilization is no report", () => {
  assert.deepEqual(claudeUsage({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.5, resetsAt: at(RESET) }, NOW),
    { harness: "claude", windows: [{ key: "seven_day", name: "weekly", limit: "", percent: 50, resetsAt: RESET }] });
  const five_hour = { utilization: 0.25, resetsAt: at(RESET) };
  const unified = claude({ rateLimitType: "five_hour", utilization: 0.25, unifiedWindows: { five_hour, seven_day: { utilization: 0.75, resetsAt: at(RESET) }, seven_day_overage_included: null } });
  assert.deepEqual(unified.map(({ key, percent }) => [key, percent]), [["five_hour", 25], ["seven_day", 75]]);
  for (const unifiedWindows of [{ five_hour: null }, [five_hour]]) {
    assert.deepEqual(claude({ rateLimitType: "five_hour", utilization: 0.5, unifiedWindows }).map(({ key, percent }) => [key, percent]), [["five_hour", 50]], "unreadable unified windows leave the event's own");
  }
  assert.equal(claude({ status: "allowed", rateLimitType: "five_hour" }), null);
  assert.equal(claude(undefined), null);
});

test("Claude's plan usage: percents and ISO resets, each model's week, and nothing for an API key", () => {
  const window = (utilization) => ({ utilization, resets_at: new Date(RESET).toISOString() });
  const answer = { rate_limits_available: true, rate_limits: {
    five_hour: window(36), seven_day: window(0.5), seven_day_opus: null, extra_usage: { utilization: 9 },
    model_scoped: [{ display_name: "Fable", ...window(2) }, { display_name: "Next", ...window(200) }, { display_name: "a@b", ...window(1) }, window(3), { display_name: "Idle", utilization: null, resets_at: null }] } };
  assert.deepEqual(claudePlanUsage(answer, NOW).windows.map(({ key, name, percent, resetsAt }) => [key, name, percent, resetsAt]), [
    ["five_hour", "5-hour", 36, RESET], ["seven_day", "weekly", 0.5, RESET], ["seven_day_overage_included", "weekly Fable", 2, RESET], ["model:Next", "weekly Next", null, RESET]]);
  assert.equal(claudePlanUsage({ ...answer, rate_limits_available: false }, NOW), null);
  assert.equal(claudePlanUsage({ rate_limits_available: true, rate_limits: null }, NOW), null);
  const event = claude({ unifiedWindows: { seven_day_overage_included: { utilization: 0.02, resetsAt: at(RESET) } } });
  assert.deepEqual(event, [{ key: "seven_day_overage_included", name: "weekly Fable", limit: "", percent: 2, resetsAt: RESET }], "the event and the poll fill one bar");
});

test("Codex's plan usage reads every limit it names, else the plan's own", () => {
  const rateLimits = { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 43_200, resetsAt: at(RESET) } };
  const keys = (answer) => codexPlanUsage(answer, NOW)?.windows.map(({ key, percent }) => [key, percent]) ?? null;
  assert.deepEqual(keys({ rateLimits, rateLimitsByLimitId: null }), [["codex:primary", 100]]);
  assert.deepEqual(keys({ rateLimits, rateLimitsByLimitId: { codex: rateLimits, spark: { limitName: "Spark", primary: { usedPercent: 3 } } } }), [["codex:primary", 100], ["spark:primary", 3]]);
  assert.equal(keys({}), null);
});

test("Codex: each window is named by its length, and a second limit by its own name", () => {
  const primary = { usedPercent: 91, windowDurationMins: 43_200, resetsAt: at(RESET) };
  assert.deepEqual(codex({ limitId: "codex", limitName: null, primary, secondary: null }), [{ key: "codex:primary", name: "30-day", limit: "", percent: 91, resetsAt: RESET }]);
  assert.deepEqual(codex({ limitId: "codex", primary: { ...primary, windowDurationMins: 300 }, secondary: { ...primary, windowDurationMins: 10_080 } }).map(({ name }) => name), ["5-hour", "weekly"]);
  assert.deepEqual(codex({ limitId: "spark", limitName: "Spark", primary }).map(({ name, limit }) => [name, limit]), [["30-day", "Spark"]]);
  assert.equal(codex({ limitId: "premium", primary: null, secondary: null }), null);
});

test("a reset reads as seconds or milliseconds, and a wrong unit is unknown", () => {
  const event = (extra) => claude({ rateLimitType: "five_hour", utilization: 0.42, ...extra });
  const window = (extra) => codex({ primary: { usedPercent: 50, windowDurationMins: 300, ...extra } });
  for (const read of [event, window]) {
    assert.equal(read({ resetsAt: at(RESET) })[0].resetsAt, RESET);
    assert.equal(read({ resetsAt: RESET })[0].resetsAt, RESET);
    assert.equal(read({ resetsAt: NOW + 60 * 24 * HOUR })[0].resetsAt, null, "past the longest window");
    assert.equal(read({ resetsAt: new Date(RESET).toISOString() })[0].resetsAt, null);
  }
  assert.equal(event({ utilization: 1.2 })[0].percent, 120, "overage");
  assert.equal(event({ utilization: 42 })[0].percent, null, "reported, but unreadable");
  assert.equal(window({ usedPercent: 250 })[0].percent, null);
});

test("an address in a limit id, name or window type is neither stored nor shown", (t) => {
  const dir = tempDir(t, "temmo-usage-"), address = "someone@example.invalid";
  assert.equal(claude({ rateLimitType: address, utilization: 0.5 }), null);
  recordAccountUsage(dir, codexUsage({ limitId: address, limitName: address, primary: { usedPercent: 50, windowDurationMins: 300, resetsAt: at(RESET) } }, NOW), NOW);
  assert.ok(!readFileSync(join(dir, "account-usage.json"), "utf8").includes("@"));
  assert.deepEqual(readAccountUsage(dir).codex.map(({ key, name, limit }) => [key, name, limit]), [["other:primary", "5-hour", "other limit"]]);
});

test("the store keeps the latest reading per window and merges a sparse update", (t) => {
  const dir = tempDir(t, "temmo-usage-");
  const report = (percent, resetsAt, name = "5-hour", limit = "", key = "codex:primary") => ({ harness: "codex", windows: [{ key, name, limit, percent, resetsAt }] });
  recordAccountUsage(dir, { harness: "claude", windows: [{ key: "seven_day", name: "weekly", limit: "", percent: 10, resetsAt: NOW + 48 * HOUR }] }, NOW);
  recordAccountUsage(dir, report(40, NOW + HOUR), NOW);
  recordAccountUsage(dir, report(42, null, null), NOW + 1000);
  assert.deepEqual(readAccountUsage(dir), {
    claude: [{ key: "seven_day", name: "weekly", limit: "", percent: 10, unreadable: false, resetsAt: NOW + 48 * HOUR, at: NOW }],
    codex: [{ key: "codex:primary", name: "5-hour", limit: "", percent: 42, unreadable: false, resetsAt: NOW + HOUR, at: NOW + 1000 }],
  });
  recordAccountUsage(dir, report(5, NOW + HOUR, "5-hour", "Spark", "spark:primary"), NOW);
  recordAccountUsage(dir, report(6, null, null, null, "spark:primary"), NOW + 1000);
  assert.equal(readAccountUsage(dir).codex[1].limit, "Spark", "an update that names no limit keeps its label");
  // A late report of a window that already reset changes nothing, and an old reset is not carried into a new window's sparse report.
  recordAccountUsage(dir, report(99, NOW + HOUR), NOW + 2 * HOUR);
  assert.equal(readAccountUsage(dir).codex[0].percent, 42);
  recordAccountUsage(dir, report(3, null, null), NOW + 2 * HOUR);
  assert.deepEqual([readAccountUsage(dir).codex[0].percent, readAccountUsage(dir).codex[0].resetsAt], [3, null]);
});

test("an unreadable percent marks the last reading until a readable one arrives", (t) => {
  const dir = tempDir(t, "temmo-usage-");
  const report = (utilization, now, resetsAt = NOW + HOUR) => recordAccountUsage(dir, claudeUsage({ rateLimitType: "five_hour", utilization, resetsAt: at(resetsAt) }, now), now);
  const view = (now) => usageView({ warnPercent: 90, harnesses: [{ harness: "claude", windows: readAccountUsage(dir).claude }] }, now);
  report(4.2, NOW);
  assert.deepEqual(view(NOW), { bars: [], unreadable: ["Claude Code 5-hour"], ended: [], silent: [] }, "no earlier reading to draw");
  report(0.95, NOW);
  assert.equal(view(NOW).bars[0].unreadable, "");
  report(4.2, NOW + 10 * 60_000);
  const [bar] = view(NOW + 10 * 60_000).bars;
  assert.deepEqual([bar.percent, bar.unreadable, bar.warn], [95, "latest report unreadable, value from 10 min ago", true]);
  report(0.96, NOW + 20 * 60_000);
  assert.deepEqual([view(NOW + 20 * 60_000).bars[0].percent, view(NOW + 20 * 60_000).bars[0].unreadable], [96, ""]);
  report(4.2, NOW + 2 * HOUR, NOW + 6 * HOUR);
  assert.deepEqual(view(NOW + 2 * HOUR), { bars: [], unreadable: ["Claude Code 5-hour"], ended: [], silent: [] }, "a new window does not inherit the old one's percent");
});

test("a wrong shape in the file is no reading, and the next report still records", (t) => {
  const dir = tempDir(t, "temmo-usage-");
  const good = { name: "weekly", limit: "", percent: 9, unreadable: false, resetsAt: null, at: NOW };
  const write = (value) => writeFileSync(join(dir, "account-usage.json"), JSON.stringify(value));
  for (const value of [null, [], 1]) { write(value); assert.deepEqual(readAccountUsage(dir), {}); }
  write({ claude: null, codex: [1], pi: { a: null, b: { percent: "9" }, "x@y": good, d: { ...good, name: "x@y" }, c: good } });
  assert.deepEqual(readAccountUsage(dir), { pi: [{ key: "c", ...good }] });
  recordAccountUsage(dir, { harness: "claude", windows: [{ key: "five_hour", name: "5-hour", limit: "", percent: 1, resetsAt: null }] }, NOW);
  assert.equal(readAccountUsage(dir).claude[0].percent, 1);
});

test("a held lock fails the record without waiting", (t) => {
  const dir = tempDir(t, "temmo-usage-"), report = { harness: "claude", windows: [{ key: "five_hour", name: "5-hour", limit: "", percent: 1, resetsAt: null }] };
  mkdirSync(join(dir, "account-usage.json.lock"));
  const wait = t.mock.method(Atomics, "wait");
  assert.throws(() => recordAccountUsage(dir, report, NOW), /locked/);
  assert.equal(wait.mock.callCount(), 0, "no blocking sleep");
});

test("an unchanged reading refreshes its age at most once a minute", (t) => {
  const dir = tempDir(t, "temmo-usage-");
  const report = { harness: "claude", windows: [{ key: "five_hour", name: "5-hour", limit: "", percent: 40, resetsAt: NOW + HOUR }] };
  const age = (now) => { recordAccountUsage(dir, report, now); return readAccountUsage(dir).claude[0].at; };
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

test("Home draws a bar per open window, marks an old one stale, and tells an ended reading from none", () => {
  const window = { key: "five_hour", name: "5-hour", limit: "", percent: 40, resetsAt: NOW + 2 * HOUR + 5 * 60_000, at: NOW };
  const view = (windows, now = NOW, harness = "claude") => usageView({ warnPercent: 90, harnesses: [{ harness, windows }, { harness: "opencode", windows: [] }] }, now);
  assert.deepEqual(view([window]), { unreadable: [], ended: [], silent: ["OpenCode"], bars: [
    { id: "claude:five_hour", title: "Claude Code 5-hour", percent: 40, fill: 40, reset: "resets in 2 h 5 min", stale: "", unreadable: "", unverified: "", warn: false }] });
  assert.equal(view([window], NOW + STALE_MS + 60_000).bars[0].stale, "stale, read 6 min ago");
  assert.deepEqual(view([window], window.resetsAt), { bars: [], unreadable: [], ended: ["Claude Code"], silent: ["OpenCode"] });
  assert.equal(view([{ ...window, percent: 104 }]).bars[0].fill, 100);
  assert.deepEqual(usageView(undefined, NOW), { bars: [], unreadable: [], ended: [], silent: [] });
  const open = { ...window, resetsAt: null };
  assert.equal(view([open], NOW + 23 * HOUR).bars[0].reset, "no reset time reported");
  assert.deepEqual(view([open], NOW + 24 * HOUR), { bars: [], unreadable: [], ended: ["Claude Code"], silent: ["OpenCode"] });
  const codexBars = view([window, { ...window, key: "spark:primary", limit: "Spark" }], NOW, "codex").bars;
  assert.deepEqual(codexBars.map((bar) => bar.title), ["Codex 5-hour", "Codex 5-hour · Spark"]);
  assert.ok(codexBars[0].unverified, "Codex's percent unit is unconfirmed");
});

test("the warning starts at the threshold, and an old reading with no reset does not raise it", () => {
  const warn = (window, now = NOW) => usageView({ warnPercent: 90, harnesses: [{ harness: "codex", windows: [{ key: "k", name: "weekly", limit: "", at: NOW, resetsAt: NOW + 48 * HOUR, ...window }] }] }, now).bars[0].warn;
  assert.equal(warn({ percent: 89.9 }), false);
  assert.equal(warn({ percent: 90 }), true);
  assert.equal(warn({ percent: 95 }, NOW + HOUR), true);
  assert.equal(warn({ percent: 95, resetsAt: null }), true);
  assert.equal(warn({ percent: 95, resetsAt: null }, NOW + HOUR), false);
});

test("a duration rounds up to the minute and shows two units", () => {
  assert.deepEqual([1, 4 * 60_000, 59.5 * 60_000, 2 * HOUR, 24 * HOUR, 76 * HOUR].map(span), ["1 min", "4 min", "1 h 0 min", "2 h 0 min", "1 d 0 h", "3 d 4 h"]);
});

const soon = at(Date.now() + HOUR);

test("the Claude adapter reports usage from an allowed rate_limit_event", async (t) => {
  const home = tempDir(t, "claude-usage-");
  const { events, ctx } = context();
  const query = () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: soon } };
      yield { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour" } };
    },
    async initializationResult() { return { models: [], commands: [] }; }, async interrupt() {}, async setPermissionMode() {}, close() {},
  });
  await createClaudeAdapter({ query }).open({ project: "demo", cwd: "/tmp/demo", permissionMode: "auto", permission: { permissionMode: "auto" }, place: "folder", env: { PATH: "/usr/bin", HOME: home, XDG_CONFIG_HOME: join(home, ".config") } }, ctx);
  await until(() => reports(events).length, "Claude usage");
  assert.equal(reports(events).length, 1);
  assert.equal(eventProblem(reports(events)[0]), null);
  assert.equal(reports(events)[0].value.windows[0].percent, 50);
});

test("the Codex adapter reports the account notification once, though it names no thread", async (t) => {
  const { events, ctx } = context();
  const params = { rateLimits: { limitId: "codex", limitName: null, primary: { usedPercent: 91, windowDurationMins: 300, resetsAt: soon }, secondary: null, planType: "pro" } };
  const adapter = codexAdapter({ command: { file: process.execPath, args: [FAKE_CODEX, ...APP_SERVER_ARGS], version: [FAKE_CODEX, "--version"] } });
  t.after(() => adapter.shutdown());
  const home = tempDir(t, "codex-limits-");
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), FAKE_CODEX_LOG: join(home, "fake.log"), FAKE_CODEX_RATE_LIMITS: JSON.stringify([params, { rateLimits: { limitId: "codex", primary: null, secondary: null } }]) };
  const options = { project: "p", cwd: "/tmp", place: "folder", permissionMode: "auto", permission: permissionSettings("codex", "auto", "folder").settings, env };
  const first = await adapter.open(options, ctx);
  await adapter.open(options, ctx);
  await first.send({ text: "hello" });
  await until(() => events.some((e) => e.type === EventType.RUN_FINISHED) && reports(events).length, "Codex usage");
  assert.deepEqual(reports(events).map((e) => e.value), [{ harness: "codex", windows: [{ key: "codex:primary", name: "5-hour", limit: "", percent: 91, resetsAt: soon * 1000 }] }]);
  assert.equal(eventProblem(reports(events)[0]), null);
});

test("the runner records a report and publishes none of it", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "claude" }), open = adapter.open;
  const value = { harness: "claude", windows: [{ key: "five_hour", name: "5-hour", limit: "", percent: 61, resetsAt: Date.now() + HOUR }] };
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

test("a report through an offline session is recorded and leaves it offline", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex" }), open = adapter.open;
  let emit, handle;
  adapter.open = async (options, context) => { emit = context.emit; return handle = await open(options, context); };
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(async () => { await runner.stop(); await fake.close(); });
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "plain", place: "folder" });
  await until(() => runner.get(session).status === "idle", "first turn to finish");
  handle.crash("the fake harness process exited");
  emit({ type: EventType.CUSTOM, name: ACCOUNT_USAGE, value: { harness: "codex", windows: [{ key: "codex:primary", name: "5-hour", limit: "", percent: 61, resetsAt: Date.now() + HOUR }] } });
  assert.equal(readAccountUsage(ctx.cfg.stateDir).codex[0].percent, 61);
  assert.equal((await runner.send(session, { text: "hello again" })).status, "offline");
});

test("the runner logs a percent it cannot read, without failing the event", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake), lines = [];
  const adapter = createFakeAdapter({ harness: "claude" }), open = adapter.open;
  let emit;
  adapter.open = (options, context) => { emit = context.emit; return open(options, context); };
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: false, log: (line) => lines.push(line) });
  t.after(async () => { await runner.stop(); await fake.close(); });
  await runner.boot();
  await runner.start({ project: "demo", harness: "claude", prompt: "plain", place: "folder" });
  await until(() => emit, "the session to open");
  emit({ type: EventType.CUSTOM, name: ACCOUNT_USAGE, value: claudeUsage({ rateLimitType: "seven_day", utilization: 4.2 }) });
  assert.deepEqual(lines.filter((line) => line.includes("account usage")), ["claude: account usage: unreadable percent for seven_day"]);
  assert.equal(readAccountUsage(ctx.cfg.stateDir).claude[0].percent, null);
});

test("a report with no window or a bad percent is an invalid event", () => {
  const problem = (value) => eventProblem({ type: EventType.CUSTOM, name: ACCOUNT_USAGE, value });
  assert.equal(problem({ harness: "codex", windows: [{ key: "k", name: null, percent: 1, resetsAt: null }] }), null);
  for (const value of [{}, { harness: "codex", windows: [] }, { harness: "codex", windows: [{ key: "k", percent: "1" }] }, { harness: "", windows: [{ key: "k", percent: 1 }] }]) {
    assert.equal(problem(value), "invalid account usage");
  }
});
