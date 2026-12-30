import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addTask, createFileBackend, reviewPacket, writeStore } from "../lib/tasks.ts";
import { sessionNames, sinceCard, sinceRows } from "../web/server/since.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const PROJECT = "demo";

// A git repo whose origin/main the test moves, with a clock advanced past the 2 s tip cache each move.
function repo(t) {
  const root = tempDir(t, "since-rows-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  const commit = title => {
    git("-c", "user.name=Builder", "-c", "user.email=builder@example.test", "commit", "-q", "--allow-empty", "-m", title);
    return git("rev-parse", "HEAD");
  };
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const setMain = sha => {
    git("update-ref", "refs/remotes/origin/main", sha);
    clock += 3000;
  };
  return { root, commit, setMain };
}

const packet = (id, commit, at) => reviewPacket({
  commit, base: "b".repeat(40), branch: `builder/${id}`, submission: id,
  criteria: "the card rows", check: { code: 0, text: "npm test: 8 pass, 0 fail" },
  numstat: "1\t1\tlib/x.ts", at,
});

// A task store on disk; each task carries the fields the row builders read.
function store(t, tasks) {
  const file = path.join(tempDir(t, "since-store-"), "demo.json");
  const doc = { v: 1, tasks: [] };
  for (const task of tasks) {
    addTask(doc, { id: task.id, title: task.title, status: task.status }, NOW);
    const entry = doc.tasks.at(-1);
    if (task.review) entry.review = task.review;
    if (task.question) entry.question = task.question;
    if (task.owner) entry.owner = task.owner;
  }
  writeStore(file, doc);
  return createFileBackend(file);
}

test("merged rows are accepted builds that reached origin/main after the mark", t => {
  const { root, commit, setMain } = repo(t);
  const landed = commit("landed");
  setMain(landed);
  const tasks = store(t, [{ id: "csv", title: "Add CSV export", status: "done",
    review: { ...packet("csv", landed, NOW), decision: { action: "accept", at: NOW + 10, by: "operator:phone" } } }]);
  const project = { name: PROJECT, tasks, root };
  assert.deepEqual(sinceRows([project], NOW).map(row => [row.kind, row.title]), [["merged", "Add CSV export"]]);
  assert.deepEqual(sinceRows([project], NOW + 20), []);
});

test("pr rows name reviews ready to land the server has not opened, only for landable projects", t => {
  const at = NOW + 30;
  const commit = "c".repeat(40);
  const tasks = store(t, [{ id: "search", title: "Speed up search", status: "review",
    review: packet("search", commit, NOW + 20),
    question: { text: "Land it?", by: "builder", at: NOW + 10, answer: { text: "merge when green", by: "operator:phone", at } } }]);
  const project = { name: PROJECT, tasks, landable: true };
  assert.deepEqual(sinceRows([project], NOW).map(row => [row.kind, row.title, row.at]), [["pr", "Speed up search", at]]);
  // A ready review at or before the mark is not "since"; an opened one, or a project that cannot land, rows nothing.
  assert.deepEqual(sinceRows([project], at), []);
  assert.deepEqual(sinceRows([{ name: PROJECT, tasks }], NOW), []);
  assert.deepEqual(sinceRows([project], NOW, new Set(["builder/search@" + commit])), []);
});

test("failed rows come from the registry's offline reason, newest first, capped with a more count", t => {
  const sessions = Array.from({ length: 8 }, (_, i) => ({ id: `codex#00000000000${i}`, online: false, offlineReason: "process exited", seenAt: NOW + (i + 1) * 1000 }));
  // Online, offline without a reason, and failures at or before the mark all stay out.
  sessions.push({ id: "codex#aaaaaaaaaaaa", online: true, seenAt: NOW + 9000 });
  sessions.push({ id: "codex#bbbbbbbbbbbb", online: false, seenAt: NOW + 9000 });
  sessions.push({ id: "codex#cccccccccccc", online: false, offlineReason: "process exited", seenAt: NOW });
  const project = { name: PROJECT, sessions };
  const rows = sinceRows([project], NOW);
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.map(row => row.kind), Array(8).fill("failed"));
  assert.deepEqual(rows.map(row => row.at), [...rows.map(row => row.at)].sort((a, b) => b - a));
  const card = sinceCard([project], NOW);
  assert.equal(card.at, NOW);
  assert.equal(card.rows.length, 6);
  assert.equal(card.more, 2);
  assert.deepEqual(card.rows.map(row => row.id), rows.slice(0, 6).map(row => row.id));
});

test("rows name the session by its thread or task title, falling back to the address", t => {
  const tasks = store(t, [{ id: "date", title: "Upgrade the date library", status: "building", owner: "codex#dddddddddddddddd" }]);
  const projects = [{ name: PROJECT,
    threads: [
      { id: "th1", title: "Fix the checkout", leadSession: "codex#aaaaaaaaaaaaaaaa", sessions: ["codex#bbbbbbbbbbbbbbbb"] },
      { id: "th2", title: "Untitled", sessions: ["codex#cccccccccccccccc"] },
    ], tasks }];
  const names = sessionNames(projects);
  assert.deepEqual(names.get("codex#aaaaaaaaaaaaaaaa"), { title: "Fix the checkout", thread: "th1" });
  assert.deepEqual(names.get("codex#bbbbbbbbbbbbbbbb"), { title: "Fix the checkout", thread: "th1" });
  // An untitled thread lends its thread link but no name; a task title lands only where no thread beat it to it.
  assert.equal(names.get("codex#cccccccccccccccc").title, undefined);
  assert.equal(names.get("codex#dddddddddddddddd").title, "Upgrade the date library");
  const sessions = ["codex#aaaaaaaaaaaaaaaa", "codex#dddddddddddddddd", "codex#eeeeeeeeeeeeeeee"].map((id, i) => ({ id, online: false, offlineReason: "process exited", seenAt: NOW + 3 - i }));
  const rows = sinceRows([{ ...projects[0], sessions }], NOW, new Set(), names);
  assert.deepEqual(rows.map(row => row.title), ["Fix the checkout", "Upgrade the date library", "codex#eeeeeeeeeeeeeeee"]);
  assert.equal(rows[0].thread, "th1");
  assert.equal("thread" in rows[1], false);
});
