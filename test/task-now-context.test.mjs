// Who is asked for a line about their task, and that a runner-owned turn's end and a merge sweep reach it.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { roleBrief } from "../lib/pattern-runs.ts";
import { briefNow, NOW_NOTE, nowNote } from "../lib/task-turn.ts";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OWNER = "claude#0123456789abcdef";

test("only a session that owns a building task and has said nothing is asked for a line", async t => {
  const home = tempDir(t, "task-now-context-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const stateDir = join(home, "state");
  mkdirSync(stateDir);
  const file = taskStoreFile("demo", env);
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "t", title: "T", status: "decided" }, 1);
  writeStore(file, doc);
  const backend = createFileBackend(file);
  const note = session => nowNote({ project: "demo", peer: "claude", session, stateDir }, env);
  assert.equal(note("0123456789abcdef"), "");
  await backend.update("t", { status: "building", owner: OWNER });
  assert.equal(note("0123456789abcdef"), NOW_NOTE);
  assert.equal(note("fedcba9876543210"), "", "a session with no task sees nothing");
  await backend.now("t", { kind: "line", by: OWNER, text: "writing the change" });
  assert.equal(note("0123456789abcdef"), "");
  assert.ok(NOW_NOTE.split(/[.;] /).length <= 4);
});

test("the briefs of roles that build or review one task ask for the line, and no other brief does", () => {
  const run = { id: "run1234567", pattern: "feature", task: "x", definition: { name: "feature", handoffs: [] } };
  const brief = (pattern, id) => roleBrief({ ...run, pattern }, { id, responsibility: "y" }, undefined, undefined);
  for (const [pattern, role] of [["feature", "engineer"], ["feature", "reviewer"], ["feature", "senior"], ["review", "reviewer"]]) assert.ok(brief(pattern, role).includes(NOW_NOTE), `${pattern}/${role}`);
  for (const [pattern, role] of [["factory", "pm"], ["scout", "scout"], ["fix-and-review", "implementer"]]) {
    assert.ok(!brief(pattern, role).includes(NOW_NOTE));
    assert.deepEqual(briefNow(pattern, role), []);
  }
});
