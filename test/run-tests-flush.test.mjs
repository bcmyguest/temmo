import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { nodeTestArgs } from "../scripts/run-tests.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const FILES = 8;
const PER_FILE = 700; // more output than the pipe and this process's read buffer hold

/** Starts npm test's node --test with nobody reading stdout; asked() is true once the runner itself has called process.exit. */
function startUnread(t, extra = "") {
  const dir = tempDir(t, "temmo-flush-");
  const marker = path.join(dir, "exit-called");
  const spy = path.join(dir, "spy.cjs");
  writeFileSync(spy, `if (!process.env.NODE_TEST_CONTEXT) { const exit = process.exit; process.exit = (...args) => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, ""); return exit(...args); }; }\n`);
  const body = `import { test } from "node:test";\nfor (let i = 0; i < ${PER_FILE}; i++) test("t" + i, () => {});\n${extra}`;
  const files = Array.from({ length: FILES }, (_, i) => path.join(dir, `f${i}.test.mjs`));
  for (const file of files) writeFileSync(file, body);
  const { NODE_TEST_CONTEXT: _context, ...outer } = process.env;
  const env = { ...outer, HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), TEMMO_PG_PORT: "1" };
  const child = spawn(process.execPath, nodeTestArgs(4, [`--require=${spy}`, ...files]), { cwd: root, env, stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  return { child, asked: () => existsSync(marker) };
}

async function untilAsked({ asked }) {
  const deadline = Date.now() + 120_000;
  while (!asked()) {
    assert.ok(Date.now() < deadline, "the runner finished its tests");
    await wait(20);
  }
}

async function readToEnd({ child }) {
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
  const [code] = await once(child, "close");
  return { code, out };
}

// A loaded host leaves npm test's reader behind; the runner then exited 0 with its summary still queued ("saw NaN of 1200").
test("npm test's node --test delivers its summary to a reader that is behind when it exits", async (t) => {
  const run = startUnread(t);
  await untilAsked(run);
  const { code, out } = await readToEnd(run);
  assert.equal(code, 0);
  assert.equal(Number(out.match(/tests (\d+)/)?.[1]), FILES * PER_FILE, out.slice(-300));
});

test("npm test's node --test keeps a failed run's exit code while it waits for the reader", async (t) => {
  const run = startUnread(t, 'test("fails", () => { throw new Error("real"); });\n');
  await untilAsked(run);
  const { code, out } = await readToEnd(run);
  assert.equal(code, 1);
  assert.match(out, new RegExp(`fail ${FILES}\\b`));
});

test("npm test's node --test fails when its output is cut short", async (t) => {
  const run = startUnread(t);
  const [code] = await once(run.child, "exit");
  assert.ok(run.asked(), "the runner ended by its own exit");
  assert.equal(code, 1);
});
