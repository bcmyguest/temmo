import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { LandRefused, mergeHold, mergePr } from "../lib/land.ts";
import { createFileBackend } from "../lib/tasks.ts";

const SHA = "a".repeat(40);
const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const exit = (status, stdout = "", stderr = "") => ({ status, stdout, stderr });
const CHECK = { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" };
const HIGH = JSON.stringify({ pr: 7, sha: SHA, level: "high", action: "operator", reason: "touches lib/land.ts" });

// A fake gh: green PR at SHA, merge succeeds, the gate answers high risk (exit 10).
function fakeRun() {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push({ file, argv, options });
    if (file === "gh" && argv[1] === "view") return ok(JSON.stringify({ state: "OPEN", headRefOid: SHA, statusCheckRollup: [CHECK] }));
    if (file === "gh" && argv[1] === "merge") return ok();
    if (argv.includes("gate")) return exit(10, HIGH);
    throw new Error("unexpected call " + file + " " + argv.join(" "));
  };
  run.calls = calls;
  return run;
}
const mergeCalls = (run) => run.calls.filter((c) => c.file === "gh" && c.argv[1] === "merge");

test("high-risk PR blocks its task on the Merge/Hold ask, then the Merge answer merges that sha", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "land-hold-"));
  dirs.push(dir);
  const backend = createFileBackend(path.join(dir, "tasks.json"));
  await backend.replaceAll({ v: 1, tasks: [{ id: "task-hold-1", title: "Gate a high-risk PR", status: "review", blockers: [], progress: [], created: 1, updated: 1 }] });
  const hold = mergeHold(backend, "task-hold-1", SHA, 7);

  const run = fakeRun();
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host", hold }), (err) => err instanceof LandRefused && /waits for the operator/.test(err.message));
  assert.equal(mergeCalls(run).length, 0, "no merge before the operator answers");
  const held = backend.get("task-hold-1");
  assert.equal(held.status, "blocked");
  assert.equal(held.question.text, "Merge #7? risk high: touches lib/land.ts");
  assert.deepEqual(held.question.options, ["Merge", "Hold"]);
  assert.match(held.progress.at(-1).text, new RegExp("merge held #7 at " + SHA));

  // The operator answers Merge: the same sha merges.
  assert.deepEqual(await mergePr(7, SHA, { run, cwd: "/host", hold, operatorMerge: true }), { merged: true, number: 7 });
  assert.deepEqual(mergeCalls(run).map((c) => c.argv), [["pr", "merge", "7", "--rebase", "--match-head-commit", SHA]]);
});
