import test, { after as afterAll } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDurable } from "../lib/durable.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A commit under synchronous=FULL waits for an fsync of the WAL; on a host with busy disks that took up to 2.6 s and
// made a durable sleep wake late. WAL with NORMAL survives a process crash, the case recover() serves.
test("the durable log commits in WAL mode without an fsync per commit", async (t) => {
  const opened = [];
  const exec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
    if (!opened.includes(this)) opened.push(this);
    return exec.call(this, sql);
  });
  const log = openDurable(path.join(tempDir({ after: afterAll }, "temmo-durable-sync-"), "runner.db"));
  t.mock.restoreAll();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.equal(opened[0].prepare("PRAGMA synchronous").get().synchronous, 1, "1 is NORMAL; 2 is FULL");
  await log.close();
});
