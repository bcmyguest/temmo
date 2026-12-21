// A Grok Build session is recorded under the cursor harness (lib/config.ts recordedHarness), and the registry marks a
// session online only when harnessProcess finds its pid (lib/sessions/registry.ts isOnline). The cursor matcher looked
// for cursor-agent alone, so a Grok session got no pid, read offline, and could not be a spawn_agent parent: the runner
// answered "spawn parent is not a live session" (runner/runner.ts spawnDepth).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { harnessProcess } from "../lib/process.ts";
import { tempDir } from "./helpers/tmp.mjs";

/**
 * A running process whose argv[0] is `bin`, standing still until killed. It is a copy of /bin/sleep, not a shell script:
 * a script's /proc cmdline is `/bin/sh <script>`, so argv[0] would not be the name under test.
 */
function standing(t, bin) {
  const dir = path.join(tempDir(t, "temmo-bin-"), "bin");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, bin);
  copyFileSync("/bin/sleep", file);
  chmodSync(file, 0o755);
  const child = spawn(file, ["30"], { stdio: "ignore" });
  t.after(() => child.kill());
  return { child, wait: () => waitFor(() => { try { return readFileSync(`/proc/${child.pid}/cmdline`, "utf8").includes(bin); } catch { return false; } }) };
}

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("the process did not start");
}

test("a Grok Build process is found as the cursor harness", async (t) => {
  // The bug: Grok's binary is `grok`, so the cursor matcher (cursor-agent only) found nothing, no pid was recorded, and
  // the session read offline. The walk goes UP from the pid given, so this asks from a child of the grok process and
  // expects that process back.
  const { child, wait } = standing(t, "grok");
  await wait();
  const found = harnessProcess("cursor", child.pid);
  assert.equal(found?.pid, child.pid, "a grok process is the cursor harness");
  assert.equal(typeof found?.start, "string", "its start tick is recorded, so a later pid reuse is not mistaken for it");
});

test("a Cursor CLI process still matches", async (t) => {
  // The Cursor CLI is recognised by its install path (/cursor-agent/), so the copy lives in one.
  const dir = path.join(tempDir(t, "temmo-cursor-"), "cursor-agent");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "cursor-agent");
  copyFileSync("/bin/sleep", file);
  chmodSync(file, 0o755);
  const child = spawn(file, ["30"], { stdio: "ignore" });
  t.after(() => child.kill());
  await waitFor(() => { try { return readFileSync(`/proc/${child.pid}/cmdline`, "utf8").includes("cursor-agent"); } catch { return false; } });
  assert.equal(harnessProcess("cursor", child.pid)?.pid, child.pid, "the Cursor CLI still matches");
});

test("a harness with no matcher answers null instead of guessing", () => {
  assert.equal(harnessProcess("not-a-harness", process.pid), null);
});
