// Nothing ever removed a dead session's registry file, so a machine accumulated one per session forever. Every UI
// snapshot reads them all through listSessions, and that read is the costliest step of the flush: a 2 s bus timeout
// expired before the answer was read and the UI answered "bus request timed out". Measured 2026-12-20: 1124 of 1137
// files in ai-collab were over a day old, median 15 days, and listSessions took 14 ms warm.
//
// The sweep keeps a file when it cannot be read, when its process or a job still runs, or when it is younger than the
// cutoff, so a session that just went quiet still shows in the list.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pruneRegistry, REGISTRY_KEEP_MS, sessionRecords } from "../lib/sessions/registry.ts";
import { processStart } from "../lib/process.ts";
import { tempDir } from "./helpers/tmp.mjs";

const DAY = 24 * 60 * 60_000;
const startOf = (pid) => processStart(pid);

/** A project state dir with the given registry records: {label, seenAt, pid}. */
function fixture(t, records) {
  const stateDir = tempDir({ after }, "temmo-registry-prune-");
  const dir = join(stateDir, "demo", "registry");
  mkdirSync(dir, { recursive: true });
  for (const { label, seenAt, pid, pidStart } of records) {
    // The real layout names the file for the whole address, not the bare label.
    writeFileSync(join(dir, `claude#${label}.json`), JSON.stringify({
      id: `claude#${label}`, sessionId: label, cwd: "/tmp/demo", harness: "claude", event: "pretooluse",
      seenAt, ...(pid ? { pid, pidStart } : {}),
    }));
  }
  return { stateDir, project: "demo", dir };
}

const files = (cfg) => readdirSync(cfg.dir).sort();

test("a dead record older than the cutoff is removed", (t) => {
  const cfg = fixture(t, [{ label: "0123456789abcdef", seenAt: Date.now() - 30 * DAY }]);
  assert.equal(pruneRegistry(cfg), 1);
  assert.deepEqual(files(cfg), []);
});

test("a record younger than the cutoff stays, so a session that just went quiet still lists", (t) => {
  const cfg = fixture(t, [{ label: "0123456789abcdef", seenAt: Date.now() - 1 * DAY }]);
  assert.equal(pruneRegistry(cfg), 0);
  assert.deepEqual(files(cfg), ["claude#0123456789abcdef.json"]);
});

test("a live process keeps its record however old", (t) => {
  const cfg = fixture(t, [{ label: "0123456789abcdef", seenAt: Date.now() - 90 * DAY, pid: process.pid, pidStart: startOf(process.pid) }]);
  assert.equal(pruneRegistry(cfg), 0, "a running session is never pruned");
  assert.deepEqual(files(cfg), ["claude#0123456789abcdef.json"]);
});

test("an unreadable record is kept: a half-written file is not evidence of a dead session", (t) => {
  const cfg = fixture(t, []);
  writeFileSync(join(cfg.dir, "claude#fedcba9876543210.json"), "{ not json");
  assert.equal(pruneRegistry(cfg), 0);
  assert.deepEqual(files(cfg), ["claude#fedcba9876543210.json"]);
  assert.equal(sessionRecords(cfg).some((r) => "unreadable" in r), true);
});

test("a pruned record's file is really gone, at the address name the registry uses", (t) => {
  // The file is named for the whole address ("claude#<label>"), not the bare label. A sweep that derives the name
  // wrongly removes nothing and still reports a count, which is how this bug survived a first run.
  const cfg = fixture(t, [
    { label: "0123456789abcdef", seenAt: Date.now() - 30 * DAY },
    { label: "fedcba9876543210", seenAt: Date.now() - 30 * DAY },
  ]);
  assert.equal(pruneRegistry(cfg), 2);
  assert.deepEqual(files(cfg), [], "the files must be gone, not merely counted");
});

test("the cutoff is a parameter, and the default keeps a week", () => {
  assert.equal(REGISTRY_KEEP_MS, 7 * DAY);
  const t = { after: () => {} };
  const cfg = fixture(t, [{ label: "0123456789abcdef", seenAt: Date.now() - 3 * DAY }]);
  assert.equal(pruneRegistry(cfg), 0, "three days old is inside the default window");
  assert.equal(pruneRegistry(cfg, { keepMs: 1 * DAY }), 1, "a one-day window removes it");
});
