// runner/lock.ts: pid reuse, half-written pid and release ownership.
// The lock file must name the holder in a way that survives pid reuse, must never be read as a half-written pid,
// and a release must not remove a lock the file has since passed to another holder.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acquireLock } from "../runner/lock.ts";
import { processStart } from "../lib/process.ts";
import { tempDir } from "./helpers/tmp.mjs";

const tmp = () => tempDir({ after }, "temmo-lock-");

// A live process whose pid we can point a lock file at, with the /proc start tick that identifies it.
function liveHolder(t, dir) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { ...process.env, HOME: dir } });
  t.after(() => child.kill());
  const start = processStart(child.pid);
  assert.ok(start, "expected /proc to expose a start tick on this platform");
  return { pid: child.pid, start };
}

test("a release removes the lock while the file is still the holder's", (t) => {
  const file = path.join(tmp(), "runner.lock");
  const release = acquireLock(file);
  assert.match(readFileSync(file, "utf8"), new RegExp(`^${process.pid} (\\d+|-)\\n$`));
  release();
  assert.equal(existsSync(file), false);
});

test("a live pid whose start tick no longer matches the lock file does not block the next start", (t) => {
  const dir = tmp();
  const file = path.join(dir, "runner.lock");
  const holder = liveHolder(t, dir);
  writeFileSync(file, `${holder.pid} ${holder.start}\n`);
  // The recorded process is alive and unchanged: it still holds the lock.
  assert.throws(() => acquireLock(file), /another runner holds/);
  // The recorded process is gone and its pid was reused: the live process has a different start tick.
  writeFileSync(file, `${holder.pid} ${Number(holder.start) + 100_000}\n`);
  const release = acquireLock(file);
  assert.match(readFileSync(file, "utf8"), new RegExp(`^${process.pid} (\\d+|-)\\n$`));
  release();
});

test("a half-written pid file does not block the next start", (t) => {
  const dir = tmp();
  const file = path.join(dir, "runner.lock");
  // A crash mid-write leaves the first bytes of a holder line; here they name pid 1, which is alive.
  // A pid alone proves nothing, so a file that is not one whole holder line must not be honored.
  const oneAlive = (() => { try { process.kill(1, 0); return true; } catch (error) { return error.code === "EPERM"; } })();
  assert.ok(oneAlive, "precondition: pid 1 is alive on this host");
  writeFileSync(file, "1\n");
  const release = acquireLock(file);
  assert.match(readFileSync(file, "utf8"), new RegExp(`^${process.pid} (\\d+|-)\\n$`));
  release();
});

test("a release leaves a lock file another process has replaced", (t) => {
  const dir = tmp();
  const file = path.join(dir, "runner.lock");
  const release = acquireLock(file);
  const holder = liveHolder(t, dir);
  // The lock passed to the next holder while this release function was still outstanding.
  const line = `${holder.pid} ${holder.start}\n`;
  writeFileSync(file, line);
  release();
  assert.ok(existsSync(file), "the new holder's lock file must survive the old holder's release");
  assert.equal(readFileSync(file, "utf8"), line);
  // The file is still the child's: a fresh acquire is refused.
  assert.throws(() => acquireLock(file), /another runner holds/);
});
