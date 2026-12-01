import assert from "node:assert/strict";
import path from "node:path";
import { test, after } from "node:test";
import { addTask, createFileBackend, reviewPacket, writeStore } from "../lib/tasks.ts";
import { acceptedAt, markSeen, seenAt, shippedSince } from "../lib/shipped.ts";
import { taskBoard } from "../web/server/task-board.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const BY = "operator:phone";
const packet = (id, at) => reviewPacket({
  commit: "a".repeat(40), base: "b".repeat(40), branch: `builder/${id}`, submission: id,
  criteria: "the check-in view ships", check: { code: 0, text: "npm test: 12 pass, 0 fail" },
  numstat: "3\t1\tlib/x.ts\n0\t2\tweb/y.jsx", at,
});

// One accepted build, one awaiting its decision, one returned, one finished with no build at all.
function docWith() {
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "landed", title: "Landed", status: "review", priority: "P1" }, NOW);
  doc.tasks[0].review = { ...packet("landed", NOW), decision: { action: "accept", at: NOW + 10, by: BY } };
  addTask(doc, { id: "waiting", title: "Waiting", status: "review" }, NOW);
  doc.tasks[1].review = packet("waiting", NOW + 5);
  addTask(doc, { id: "returned", title: "Returned", status: "decided" }, NOW);
  doc.tasks[2].review = { ...packet("returned", NOW), decision: { action: "return", at: NOW + 20, by: BY, note: "try again" } };
  addTask(doc, { id: "older", title: "Older", status: "done" }, NOW);
  doc.tasks[3].review = { ...packet("older", NOW), decision: { action: "accept", at: NOW - 1000, by: BY } };
  addTask(doc, { id: "plain", title: "Plain", status: "done" }, NOW);
  return doc;
}

test("shipped lists accepted builds newest first and leaves awaiting-merge out", () => {
  const shipped = shippedSince(docWith().tasks);
  assert.deepEqual(shipped.map(entry => entry.id), ["landed", "older"]);
  assert.deepEqual(shipped[0], {
    id: "landed", title: "Landed", priority: "P1", at: NOW + 10, by: BY, commit: "a".repeat(40), branch: "builder/landed",
    files: [{ path: "lib/x.ts", insertions: 3, deletions: 1 }, { path: "web/y.jsx", insertions: 0, deletions: 2 }],
    insertions: 3, deletions: 3, more: 0, criteria: "the check-in view ships", check: "npm test: 12 pass, 0 fail",
  });
  assert.equal(shippedSince([], 0).length, 0);
  assert.equal(acceptedAt(docWith().tasks[1]), 0, "an undecided packet is not shipped");
  assert.equal(acceptedAt(docWith().tasks[2]), 0, "a returned packet is not shipped");
});

test("the check-in moment cuts older builds out", () => {
  const doc = docWith();
  assert.deepEqual(shippedSince(doc.tasks, seenAt(doc)).map(entry => entry.id), ["landed", "older"]);
  markSeen(doc, { by: BY, at: NOW + 1 });
  assert.equal(seenAt(doc), NOW + 1);
  assert.deepEqual(shippedSince(doc.tasks, seenAt(doc)).map(entry => entry.id), ["landed"]);
  markSeen(doc, { by: BY, at: NOW + 11 });
  assert.deepEqual(shippedSince(doc.tasks, seenAt(doc)), [], "nothing newer than the last check-in");
  assert.equal(seenAt({ v: 1, tasks: [] }), 0, "never checked in counts everything");
});

test("the store keeps the check-in and the board snapshot ships both lists", async () => {
  const file = path.join(tempDir({ after }, "shipped-"), "demo.json");
  writeStore(file, docWith());
  const backend = createFileBackend(file);
  assert.equal(seenAt(backend.projectBoard()), 0);
  const board = taskBoard(backend, []);
  assert.equal(board.seen, 0);
  assert.deepEqual(board.shipped.map(entry => entry.id), ["landed", "older"]);

  const entry = await backend.markSeen({ by: BY }, NOW + 1);
  assert.deepEqual(entry, { at: NOW + 1, by: BY });
  const next = taskBoard(backend, []);
  assert.equal(next.seen, NOW + 1);
  assert.deepEqual(next.shipped.map(item => item.id), ["landed"], "the board re-reads the store");
  assert.deepEqual(next.tasks.map(task => task.id), ["landed", "waiting", "returned", "older", "plain"], "the board itself is unchanged");
});
