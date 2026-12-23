import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { testRoot } from "./helpers/global-setup.mjs";
import { tempDir } from "./helpers/tmp.mjs";

test("testRoot uses memory only when the mount and the host both have room, and a caller's TMPDIR wins", (t) => {
  const dir = tempDir(t, "temmo-root-");
  assert.equal(testRoot({ env: {}, dir, minFree: 1, freeMemory: 2 }), dir);
  assert.equal(testRoot({ env: {}, dir, minFree: 3, freeMemory: 2 }), os.tmpdir());
  assert.equal(testRoot({ env: {}, dir: path.join(dir, "missing"), minFree: 1, freeMemory: 2 }), os.tmpdir());
  assert.equal(testRoot({ env: { TMPDIR: "/elsewhere" }, dir, minFree: 1, freeMemory: 2 }), "/elsewhere");
});

test("testRoot removes a killed run's dir after an hour and leaves a live run's", (t) => {
  const dir = tempDir(t, "temmo-root-");
  const [killed, live] = ["aic-killed", "aic-live"].map((name) => path.join(dir, name));
  for (const d of [killed, live]) mkdirSync(d);
  const old = Date.now() / 1000 - 7200;
  utimesSync(killed, old, old);
  testRoot({ env: {}, dir, minFree: 1, freeMemory: 2 });
  assert.equal(existsSync(killed), false);
  assert.equal(existsSync(live), true);
});
