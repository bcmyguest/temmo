// runner/lock.ts: a reused pid, a half-written pid file, and a release after the lock passed on.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acquireLock } from "../runner/lock.ts";
import { processStart } from "../lib/process.ts";
import { tempDir } from "./helpers/tmp.mjs";

const linux = { skip: process.platform !== "linux" && "needs /proc" };

// A live process a lock file can name, with its /proc start tick.
function lab(t) {
  const file = path.join(tempDir({ after }, "temmo-lock-"), "runner.lock");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => child.kill());
  return { file, pid: child.pid, start: processStart(child.pid) };
}

test("a pid that now belongs to another process does not block the next start", linux, (t) => {
  const { file, pid, start } = lab(t);
  writeFileSync(file, `${pid}\n`);
  writeFileSync(`${file}.start`, `${pid} ${start}\n`);
  assert.throws(() => acquireLock(file), /another runner holds/, "the holder itself keeps the lock");
  writeFileSync(`${file}.start`, `${pid} ${Number(start) + 1}\n`);
  acquireLock(file)();
});

test("a live runner from before the start file keeps its lock", (t) => {
  const { file, pid } = lab(t);
  writeFileSync(file, `${pid}\n`);
  assert.throws(() => acquireLock(file), /another runner holds/);
  // Left by an earlier holder: it says nothing about this pid.
  writeFileSync(`${file}.start`, `${pid + 1} 1\n`);
  assert.throws(() => acquireLock(file), /another runner holds/);
});

test("a half-written pid does not block the next start", (t) => {
  const { file, pid } = lab(t);
  // No newline: the write was cut off, so the digits may be the front of a longer pid.
  writeFileSync(file, String(pid));
  acquireLock(file)();
});

test("a release removes its own lock and leaves one that passed to another process", (t) => {
  const { file, pid } = lab(t);
  const release = acquireLock(file);
  writeFileSync(file, `${pid}\n`);
  release();
  assert.equal(readFileSync(file, "utf8"), `${pid}\n`);
  writeFileSync(file, `${process.pid}\n`);
  release();
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(`${file}.start`), false);
});
