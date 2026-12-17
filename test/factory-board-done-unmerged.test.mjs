import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { closeObsoletePrs } from "../lib/factory-board.ts";
import { createFileBackend } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const URL_OF = (n) => `https://github.com/o/r/pull/${n}`;
const LANE = "claude#aaaaaaaaaaaaaaaa";

async function store(t, tasks) {
  const backend = createFileBackend(path.join(tempDir(t, "temmo-board-done-"), "tasks.json"));
  for (const { id, status, notes } of tasks) {
    await backend.add({ id, title: id, status });
    for (const text of notes) await backend.update(id, { progress: { by: LANE, text } });
  }
  return backend;
}

const pr = (number, state) => ({ number, url: URL_OF(number), state, headRefName: `team/x${number}` });
const ghRun = (calls) => async (file, argv) => { calls.push([file, ...argv]); return { status: 0, stdout: "", stderr: "" }; };

test("a done task whose PRs never merged keeps its open PR, live or in shadow", async (t) => {
  const tasks = await store(t, [
    { id: "unlanded", status: "done", notes: [`PR ${URL_OF(30)}`] },
    { id: "closed-before", status: "done", notes: [`first ${URL_OF(31)}`, `again ${URL_OF(32)}`] },
  ]);
  const prs = [pr(30, "OPEN"), pr(31, "CLOSED"), pr(32, "OPEN")];
  const calls = [];
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: false, run: ghRun(calls) }), []);
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: true, run: ghRun(calls) }), []);
  assert.equal(calls.length, 0, "no PR closes while the task's work has not landed");
});

test("a done task whose work merged in another PR closes its leftover open PR and names the merge", async (t) => {
  const tasks = await store(t, [{ id: "landed", status: "done", notes: [`landed ${URL_OF(40)}`, `follow-up ${URL_OF(41)}`] }]);
  const prs = [pr(40, "MERGED"), pr(41, "OPEN")];
  const calls = [];
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: true, run: ghRun(calls) }), ["closed #41: task landed is done; #40 merged"]);
  assert.deepEqual(calls.map((call) => call[3]), ["41"]);
  assert.match(calls[0][5], /task landed is done; #40 merged\. The branch team\/x41 stays/);
});
