import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openDurable } from "../lib/durable.ts";
import { loadSchedules, registerSchedules, tickFn } from "../runner/schedules.ts";
import { tempDir } from "./helpers/tmp.mjs";

const tmp = () => tempDir({ after }, "temmo-precheck-");
const node = (code) => [process.execPath, "-e", code];
// A scratch HOME for the code under test, so nothing reads or writes the operator's config.
const scratchEnv = (dir) => ({ HOME: dir, PATH: process.env.PATH });
const wf = { step: async (_name, fn) => fn() };

test("loadSchedules accepts precheck and disabled, and reports bad values", () => {
  const dir = tmp();
  const file = path.join(dir, "schedules.json");
  const base = { name: "factory", everyMinutes: 30, cwd: dir, command: ["x"] };
  writeFileSync(file, JSON.stringify([{ ...base, precheck: ["node", "-e", "0"], disabled: true }]));
  const ok = loadSchedules({ TEMMO_SCHEDULES: file });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.entries[0].precheck, ["node", "-e", "0"]);
  assert.equal(ok.entries[0].disabled, true);

  const bad = [{ precheck: [] }, { precheck: "node" }, { precheck: [1] }, { disabled: "yes" }, { disabled: 1 }];
  for (const extra of bad) {
    writeFileSync(file, JSON.stringify([{ ...base, ...extra }]));
    const { entries, errors } = loadSchedules({ TEMMO_SCHEDULES: file });
    assert.deepEqual([entries.length, errors.length], [0, 1], JSON.stringify(extra));
    assert.match(errors[0], /schedules\.json entry 0/);
  }
});

test("a precheck that exits non-zero skips the tick before the command starts", async () => {
  const dir = tmp();
  const marker = path.join(dir, "ran");
  const logs = [];
  const entry = {
    name: "factory", everyMs: 60_000, cwd: dir, timeoutMs: 10_000,
    command: node(`require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`),
    precheck: node("process.exit(3)"),
  };
  const result = await tickFn(entry, { env: scratchEnv(dir), projects: [], log: (line) => logs.push(line) })(new Date(0), new Date(0), wf);
  assert.equal(existsSync(marker), false);
  assert.equal(result.ok, false);
  assert.equal(result.skipped, "precheck exit 3");
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^factory: skipped \(precheck exit 3\) in \d+ ms$/);
});

test("a precheck that exits zero lets the command run", async () => {
  const dir = tmp();
  const marker = path.join(dir, "ran");
  const logs = [];
  const entry = {
    name: "factory", everyMs: 60_000, cwd: dir, timeoutMs: 10_000,
    command: node(`require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`),
    precheck: node("process.exit(0)"),
  };
  const result = await tickFn(entry, { env: scratchEnv(dir), projects: [], log: (line) => logs.push(line) })(new Date(0), new Date(0), wf);
  assert.equal(existsSync(marker), true);
  assert.equal(result.ok, true);
  assert.equal(result.skipped, undefined);
  assert.match(logs[0], /^factory: ok in \d+ ms$/);
});

test("a precheck that times out or cannot start also skips the tick", async () => {
  const dir = tmp();
  const logs = [];
  const entry = {
    name: "factory", everyMs: 60_000, cwd: dir, timeoutMs: 200,
    command: node("0"),
    precheck: node("setInterval(() => {}, 1000)"),
  };
  const slow = await tickFn(entry, { env: scratchEnv(dir), projects: [], graceMs: 50, log: (line) => logs.push(line) })(new Date(0), new Date(0), wf);
  assert.equal(slow.ok, false);
  assert.match(slow.skipped, /^precheck timed out$/);
  const missing = await tickFn({ ...entry, precheck: ["/nonexistent/precheck-bin"], timeoutMs: 10_000 }, { env: scratchEnv(dir), projects: [], log: (line) => logs.push(line) })(new Date(0), new Date(0), wf);
  assert.equal(missing.ok, false);
  assert.match(missing.skipped, /^precheck did not start$/);
});

test("a disabled schedule is loaded but not registered until its disabled key is removed", async () => {
  const dir = tmp();
  const logs = [];
  const durable = openDurable(":memory:");
  const base = { everyMs: 60_000, cwd: dir, command: node("0"), timeoutMs: 10_000 };
  const names = registerSchedules(durable, [
    { name: "on", ...base },
    { name: "off", ...base, disabled: true },
  ], { env: scratchEnv(dir), projects: [], log: (line) => logs.push(line) });
  assert.deepEqual(names, ["on"]);
  assert.match(logs.join("\n"), /^off: paused \(disabled in schedules\.json\)$/m);
  await durable.close();
});
