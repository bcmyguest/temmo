import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addTask, createFileBackend, reviewPacket, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { markSeen, seenAt } from "../lib/shipped.ts";
import { shippedBuilds, shippedSinceCheckIn } from "../web/server/shipped.ts";
import { taskBoard } from "../web/server/task-board.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const BY = "operator:phone";
const PROJECT = "demo";

// A linear history: c1 (landed), c2 (awaiting), c3 (returned), c4 (accepted, not yet on origin/main).
function repo(t) {
  const root = tempDir(t, "shipped-since-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  const commit = title => {
    git("-c", "user.name=Builder", "-c", "user.email=builder@example.test", "commit", "-q", "--allow-empty", "-m", title);
    return git("rev-parse", "HEAD");
  };
  const shas = { landed: commit("landed"), awaiting: commit("awaiting"), returned: commit("returned"), unmerged: commit("unmerged") };
  // origin/main's tip is cached for 2 s, so each move also advances a mocked clock past that window.
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const setMain = sha => {
    git("update-ref", "refs/remotes/origin/main", sha);
    clock += 3000;
  };
  setMain(shas.landed);
  return { root, shas, setMain };
}

const packet = (id, commit, at) => reviewPacket({
  commit, base: "b".repeat(40), branch: `builder/${id}`, submission: id,
  criteria: "the check-in view ships", check: { code: 0, text: "npm test: 12 pass, 0 fail" },
  numstat: "3\t1\tlib/x.ts\n0\t2\tweb/y.jsx", at,
});

function docWith(shas) {
  const doc = { v: 1, tasks: [] };
  const add = (id, status, review) => {
    addTask(doc, { id, title: id[0].toUpperCase() + id.slice(1), status, priority: "P1" }, NOW);
    if (review) doc.tasks.at(-1).review = review;
  };
  add("landed", "done", { ...packet("landed", shas.landed, NOW), decision: { action: "accept", at: NOW + 10, by: BY } });
  add("awaiting", "review", packet("awaiting", shas.awaiting, NOW + 5));
  add("returned", "decided", { ...packet("returned", shas.returned, NOW), decision: { action: "return", at: NOW + 15, by: BY, note: "try again" } });
  add("unmerged", "done", { ...packet("unmerged", shas.unmerged, NOW), decision: { action: "accept", at: NOW + 20, by: BY } });
  add("plain", "done");
  return doc;
}

test("shipped builds are accepted packets whose commit is on origin/main, newest first", t => {
  const { root, shas, setMain } = repo(t);
  const doc = docWith(shas);
  assert.deepEqual(shippedBuilds(doc.tasks, PROJECT, root).map(entry => entry.id), ["landed"]);
  setMain(shas.unmerged);
  assert.deepEqual(shippedBuilds(doc.tasks, PROJECT, root).map(entry => entry.id), ["unmerged", "landed"]);
  const [landed] = shippedBuilds(doc.tasks, PROJECT, root).slice(-1);
  assert.deepEqual(landed, {
    project: PROJECT, id: "landed", title: "Landed", priority: "P1", commit: shas.landed, at: NOW + 10, by: BY,
    branch: "builder/landed", files: [{ path: "lib/x.ts", insertions: 3, deletions: 1 }, { path: "web/y.jsx", insertions: 0, deletions: 2 }],
    insertions: 3, deletions: 3, more: 0, criteria: "the check-in view ships", check: "npm test: 12 pass, 0 fail",
  });
});

test("an accepted build that has not reached origin/main stays out until it lands", t => {
  const { root, shas, setMain } = repo(t);
  const doc = docWith(shas);
  const seen = NOW + 5;
  assert.deepEqual(shippedBuilds(doc.tasks, PROJECT, root, seen).map(entry => entry.id), ["landed"]);
  // A merge that lands while the view is open shows at the next check-in.
  setMain(shas.unmerged);
  assert.deepEqual(shippedBuilds(doc.tasks, PROJECT, root, seen).map(entry => entry.id), ["unmerged", "landed"]);
});

test("Mark seen alone moves the checkpoint and leaves the store's tasks unchanged", t => {
  const { root, shas, setMain } = repo(t);
  setMain(shas.unmerged);
  const doc = docWith(shas);
  const before = structuredClone(doc.tasks);
  assert.equal(seenAt(doc), 0);
  const entry = markSeen(doc, { by: BY, at: NOW + 15 });
  assert.deepEqual(entry, { at: NOW + 15, by: BY });
  assert.equal(seenAt(doc), NOW + 15);
  assert.deepEqual(shippedBuilds(doc.tasks, PROJECT, root, seenAt(doc)).map(item => item.id), ["unmerged"]);
  assert.deepEqual(doc.tasks, before);
});

test("Home and the Tasks view read one server-side cut-off", async t => {
  const { root, shas, setMain } = repo(t);
  setMain(shas.unmerged);
  const file = path.join(tempDir(t, "shipped-cutoff-"), "demo.json");
  writeStore(file, docWith(shas));
  const backend = createFileBackend(file);
  const ids = list => list.map(item => item.id);
  assert.deepEqual(ids(shippedSinceCheckIn(backend, PROJECT, root)), ["unmerged", "landed"]);
  const board = taskBoard(backend, [], [], [], undefined, undefined, { project: PROJECT, root });
  assert.deepEqual(ids(board.shipped), ["unmerged", "landed"]);
  assert.equal(board.seen, 0);
  await backend.markSeen({ by: BY }, NOW + 25);
  assert.deepEqual(ids(shippedSinceCheckIn(backend, PROJECT, root)), []);
  const next = taskBoard(backend, [], [], [], undefined, undefined, { project: PROJECT, root });
  assert.deepEqual(ids(next.shipped), []);
  assert.equal(next.seen, NOW + 25);
});
