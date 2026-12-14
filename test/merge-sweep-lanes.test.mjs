// The merge sweep on factory lane PRs: team/<run>--<slug> maps to the factory run, a feature child run's reviewer
// approves it, a stale approval asks the PM for a re-review once per head, and a never path still waits for a tap.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep, reviewersOf, runOfBranch } from "../lib/merge-sweep.ts";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8").replace(/"mode": "\w+"/, '"mode": "live"');
const sha = (c) => c.repeat(40);
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const PM = "claude#pm0001";
const LANE = "claude#lane01";
const REVIEWER = "claude#rev001";
// The factory pattern: no reviewer role; feature child runs (run:<id>) hold the reviewers.
const runs = {
  fact0001: { id: "fact0001", instances: { pm: [PM], lane: [LANE, "claude#lane02"], feature: ["run:feat0001", "run:feat0002"] } },
  feat0001: { id: "feat0001", parent: { run: "fact0001" }, instances: { engineer: ["claude#eng001"], reviewer: [REVIEWER] } },
  feat0002: { id: "feat0002", parent: { run: "fact0001" }, instances: { engineer: ["claude#eng002"], reviewer: ["claude#rev002"], loop: ["run:fact0001"] } },
};
const runOf = (id) => runs[id];
const lanePr = (c, extra = {}) => ({ number: 310, headRefName: "team/fact0001--lane-a", headRefOid: sha(c), isDraft: true, statusCheckRollup: green, ...extra });

function fakes({ prs, tasks: list, files = [{ filename: "lib/foo.ts", status: "modified", additions: 5, deletions: 0 }] }) {
  const calls = [];
  const sent = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "git" && argv[0] === "show") return ok(POLICY);
    if (file === "git" && argv[0] === "merge-base" && argv[1] === "--is-ancestor") return { status: 1, stdout: "", stderr: "" };
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify(prs));
    if (file === "gh" && argv[0] === "api") return ok(files.map((item) => JSON.stringify(item)).join("\n"));
    return ok();
  };
  const tasks = {
    list: () => list,
    update: async (id, patch) => {
      const task = list.find((item) => item.id === id);
      if (patch.status) task.status = patch.status;
      if (patch.progress) (task.progress ??= []).push(patch.progress);
      if (patch.ask) task.question = patch.ask;
      return task;
    },
  };
  const notify = async (address, text) => { sent.push([address, text]); };
  const sweep = async () => (await mergeSweep({ cwd: "/repo", tasks, runOf, run, notify })).map((item) => [item.action, item.detail]);
  const merges = () => calls.filter((call) => call[0] === "gh" && call[2] === "merge");
  return { sweep, sent, merges, tasks: list };
}

test("a team/<run>--<slug> branch and its -r<n> rewrite map to the run; other names do not", () => {
  for (const branch of ["team/fact0001", "team/fact0001--lane-a", "team/fact0001--lane-a-r2", "team/fact0001/lane-a", "team/fact0001-r1"]) assert.equal(runOfBranch(branch), "fact0001", branch);
  for (const branch of ["team/fa", "team/FACT0001--x", "feat/fact0001", "team/fact0001 x"]) assert.equal(runOfBranch(branch), undefined, branch);
});

test("reviewersOf follows run:<id> child runs, bounded and without looping on a cycle", () => {
  assert.deepEqual([...reviewersOf(runs.fact0001, runOf)].sort(), [REVIEWER, "claude#rev002"]);
  assert.deepEqual([...reviewersOf(runs.fact0001)], []);
  assert.deepEqual([...reviewersOf(runs.fact0001, runOf, 0)], []);
});

test("a feature child's reviewer approving the lane PR's exact head lets the sweep merge it on green", async () => {
  const f = fakes({ prs: [lanePr("a")], tasks: [{ id: "t1", status: "building", owner: LANE, progress: [{ by: REVIEWER, text: `approved ${sha("a")}` }] }] });
  assert.deepEqual(await f.sweep(), [["merged", "low risk"]]);
  assert.deepEqual(f.merges()[0], ["gh", "pr", "merge", "310", "--rebase", "--match-head-commit", sha("a")]);
  assert.equal(f.tasks[0].status, "done");
});

test("an approval from a session outside the run and its child runs does not count", async () => {
  const f = fakes({ prs: [lanePr("a")], tasks: [{ id: "t1", status: "building", progress: [{ by: LANE, text: `approved ${sha("a")}` }] }] });
  assert.deepEqual(await f.sweep(), [["skipped", "no approval for this head"]]);
  assert.equal(f.merges().length, 0);
});

test("a stale approval asks the run's PM for a review of the exact head once per head, and nothing merges", async () => {
  const tasks = [{ id: "t1", status: "building", owner: LANE, progress: [{ by: REVIEWER, text: `approved ${sha("a")}` }, { by: LANE, text: "PR https://github.com/acme/demo/pull/310" }] }];
  const f = fakes({ prs: [lanePr("b")], tasks });
  const first = await f.sweep();
  assert.deepEqual(first.map(([action]) => action), ["review asked", "skipped"]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], PM);
  assert.match(f.sent[0][1], new RegExp(`^PR #310 head ${sha("b")} lacks an approval from a reviewer; request review`));
  assert.match(tasks[0].progress.at(-1).text, new RegExp(`^review requested #310 at ${sha("b")}: `));
  assert.deepEqual((await f.sweep()).map(([action]) => action), ["skipped"]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.merges().length, 0);
  // A new head asks again.
  const g = fakes({ prs: [lanePr("c")], tasks });
  assert.deepEqual((await g.sweep()).map(([action]) => action), ["review asked", "skipped"]);
  assert.equal(g.sent.length, 1);
});

test("a lane PR that touches a never path still waits for the operator's tap", async () => {
  const f = fakes({ prs: [lanePr("a")], files: [{ filename: "runner/runner.ts", status: "modified", additions: 5, deletions: 0 }], tasks: [{ id: "t1", status: "building", progress: [{ by: REVIEWER, text: `approved ${sha("a")}` }] }] });
  assert.deepEqual(await f.sweep(), [["asked", "the runner"]]);
  assert.match(f.tasks[0].question.text, /^Merge #310 \(aaaaaaaaaaaa\)\? It touches the runner\.$/);
  assert.equal(f.merges().length, 0);
});
