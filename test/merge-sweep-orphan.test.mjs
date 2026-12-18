import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep } from "../lib/merge-sweep.ts";

// A PR whose feature run ended has nobody left to review it: the sweep starts a review run instead of telling a gone session.
const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const live = POLICY.replace(/"mode": "\w+"/, '"mode": "live"');
const shadow = POLICY.replace(/"mode": "\w+"/, '"mode": "shadow"');
const sha = (c) => c.repeat(40);
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const NO_STATUS = { level: null, action: "wait", reason: "no harness/review status at the head" };

const featureRun = (status) => (id) => ({
  id, status,
  instances: { engineer: ["claude#eng"], reviewer: ["claude#rev2"] },
  failovers: [{ role: "reviewer", index: 0, replaced: "claude#rev1", from: "claude:claude-opus-5-5", to: "claude:claude-opus-5-5" }],
  definition: { roles: [{ id: "engineer", harness: "claude", model: "claude-haiku-5-5" }, { id: "reviewer", harness: "claude", model: "claude-opus-5-5" }] },
});
const reviewRun = { id: "revrun01", status: "running", pattern: "review", instances: { reviewer: ["cursor#grok"] }, definition: { roles: [{ id: "reviewer", harness: "cursor", model: "grok-4.7-high" }] } };
const runs = (status, review = reviewRun) => (id) => (id === reviewRun.id ? review : featureRun(status)(id));

function fakes({ prs, policy = live, list, status = "done", gate, review, factoryOn }) {
  const calls = [];
  const updates = [];
  const started = [];
  let reviewed = false;
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === process.execPath && gate) {
      if (argv[1] === "risk") return { status: 0, stdout: JSON.stringify({ level: "low", rules: [] }), stderr: "" };
      if (argv[1] === "review") { reviewed = true; return { status: 0, stdout: "posted\n", stderr: "" }; }
      return reviewed ? { status: 0, stdout: "", stderr: "" } : { status: 20, stdout: JSON.stringify({ sha: argv[4], ...NO_STATUS }), stderr: "" };
    }
    if (file === "git" && argv[0] === "show") return { status: 0, stdout: policy, stderr: "" };
    if (file === "gh" && argv[1] === "list") return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    if (file === "gh" && argv[0] === "api") return { status: 0, stdout: JSON.stringify({ filename: "lib/foo.ts", status: "modified", additions: 3, deletions: 0 }), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const tasks = { list: () => list, update: async (id, patch) => {
    updates.push([id, patch]);
    const task = list.find((item) => item.id === id);
    if (patch.progress) task.progress.push(patch.progress);
    if (patch.status) task.status = patch.status;
    if (patch.owner === null) delete task.owner;
    return {};
  } };
  const startReview = async (task, brief) => { started.push([task.id, brief]); return reviewRun.id; };
  const told = [];
  const notify = async (address, text) => { told.push([address, text]); };
  const sweep = (extra = {}) => mergeSweep({ cwd: "/repo", tasks, runOf: runs(status, review), run, notify, startReview, ...(factoryOn ? { factoryOn } : {}), ...extra });
  return { calls, updates, started, told, sweep, tasks };
}
const pr = (n, c) => ({ number: n, headRefName: `team/featrun${n}`, headRefOid: sha(c), isDraft: true, statusCheckRollup: green });
const finding = { by: "claude#rev1", text: "finding high f1: the retry loop never ends" };
const marker = (n, c) => new RegExp(`^review started #${n} at ${sha(c)}: run ${reviewRun.id}\\b`);

test("an ended run whose head lacks approval starts one review run per head and records it", async () => {
  const f = fakes({ prs: [pr(7, "b")], list: [{ id: "foo", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("a")}` }] }] });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["review started", "skipped"]);
  assert.equal(f.started.length, 1);
  assert.equal(f.started[0][0], "foo");
  assert.match(f.started[0][1], new RegExp(`PR #7 at exact head ${sha("b")} on branch team/featrun7`));
  assert.match(f.started[0][1], new RegExp(`approved ${sha("b")}`));
  assert.match(f.updates[0][1].progress.text, marker(7, "b"));
  assert.deepEqual(f.told, []);
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["skipped"]);
  assert.equal(f.started.length, 1);
});

test("an ended run whose approved head is blocked on open findings starts a review briefed with each finding", async () => {
  const f = fakes({ prs: [pr(7, "a")], list: [{ id: "foo", status: "review", progress: [finding, { by: "claude#rev2", text: `approved ${sha("a")}` }] }] });
  const out = await f.sweep();
  assert.deepEqual(out.map((item) => item.action), ["review started"]);
  assert.match(out[0].detail, /high f1/);
  const brief = f.started[0][1];
  assert.match(brief, /high f1: the retry loop never ends/);
  assert.match(brief, /resolved <id>/);
  assert.match(brief, new RegExp(`approved ${sha("a")}`));
  assert.deepEqual(f.told, []);
  assert.equal(f.started.length, 1);
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["blocked"]);
  assert.equal(f.started.length, 1);
});

test("a running run keeps the old behavior: the PM is asked and the approver told, no review run starts", async () => {
  const pm = (id) => ({ ...featureRun("running")(id), instances: { ...featureRun("running")(id).instances, pm: ["claude#pm"] } });
  const ask = fakes({ prs: [pr(7, "b")], status: "running", list: [{ id: "foo", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("a")}` }] }] });
  assert.deepEqual((await ask.sweep({ runOf: pm })).map((item) => item.action), ["review asked", "skipped"]);
  const tell = fakes({ prs: [pr(7, "a")], status: "running", list: [{ id: "foo", status: "review", progress: [finding, { by: "claude#rev2", text: `approved ${sha("a")}` }] }] });
  assert.deepEqual((await tell.sweep()).map((item) => item.action), ["blocked"]);
  assert.deepEqual([...ask.started, ...tell.started], []);
  assert.equal(tell.told[0][0], "claude#rev2");
});

test("the started review run's approval and resolved entries count, and its model passes the author check", async () => {
  const list = [{ id: "foo", status: "review", progress: [finding, { by: "claude#rev2", text: `approved ${sha("a")}` }] }];
  const f = fakes({ prs: [pr(7, "a")], list, gate: true });
  await f.sweep();
  list[0].progress.push({ by: "cursor#grok", text: "resolved f1" });
  const out = await f.sweep();
  assert.deepEqual(out.map((item) => item.action), ["reviewed", "merged"]);
  assert.match(out[0].detail, /author claude-haiku-5-5, reviewer claude-opus-5-5/);
  const head = fakes({ prs: [pr(8, "c")], list: [{ id: "bar", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("b")}` }] }], gate: true });
  await head.sweep();
  head.tasks.list()[0].progress.push({ by: "cursor#grok", text: `approved ${sha("c")}` });
  const merged = await head.sweep();
  assert.deepEqual(merged.map((item) => item.action), ["reviewed", "merged"]);
  assert.match(merged[0].detail, /author claude-haiku-5-5, reviewer grok-4.7-high/);
});

test("a stranger's approval does not count just because a review run was started", async () => {
  const f = fakes({ prs: [pr(8, "c")], list: [{ id: "bar", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("b")}` }] }] });
  await f.sweep();
  f.tasks.list()[0].progress.push({ by: "claude#stranger", text: `approved ${sha("c")}` });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["skipped"]);
});

test("shadow mode says it would start a review and starts and writes nothing", async () => {
  const f = fakes({ policy: shadow, prs: [pr(7, "b"), pr(9, "a")], list: [{ id: "foo", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("a")}` }, finding] }] });
  const out = await f.sweep();
  assert.deepEqual(out.map((item) => item.action), ["would start review", "skipped", "would start review"]);
  assert.deepEqual(f.started, []);
  assert.deepEqual(f.updates, []);
});

test("a review run that fails to start reports why and writes no marker, so the next sweep tries again", async () => {
  const f = fakes({ prs: [pr(7, "b")], list: [{ id: "foo", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("a")}` }] }] });
  const out = await f.sweep({ startReview: async () => { throw new Error("4 team runs are unsettled"); } });
  assert.equal(out[0].action, "error");
  assert.match(out[0].detail, /could not start a review run: 4 team runs are unsettled/);
  assert.deepEqual(f.updates, []);
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["review started", "skipped"]);
});

// A review run that ended without approving the head hands the task back to the factory once per (head, run).
const CHANGES = "changes requested on b9ca48b7: f5 Waiting order unproven, f6 stale Home Merge docs";
const ended = (handoffs) => ({ ...reviewRun, status: "done", handoffs });
const reviewing = (extra = []) => [{ id: "foo", status: "review", progress: [{ by: "claude#rev2", text: `approved ${sha("a")}` }, { by: "merge-sweep", text: `review started #7 at ${sha("b")}: run ${reviewRun.id}` }, ...extra] }];
const on = () => true;

test("an ended review run's changes-requested handoff is recorded and the task goes back to a lane on the PR's branch, once", async () => {
  const list = reviewing();
  const f = fakes({ prs: [pr(7, "b")], list, review: ended([{ seq: 1, from: "reviewer", to: "done", on: "reviewed", note: CHANGES }]), factoryOn: on });
  const out = await f.sweep();
  assert.deepEqual(out.map((item) => item.action), ["handed back", "skipped"]);
  assert.match(out[0].detail, /changes requested/);
  assert.equal(f.updates.length, 1);
  const [id, patch] = f.updates[0];
  assert.equal(id, "foo");
  assert.equal(patch.status, "decided");
  assert.equal(patch.owner, null);
  assert.equal(patch.progress.by, "merge-sweep");
  assert.ok(patch.progress.text.startsWith(`review result #7 at ${sha("b")}: run ${reviewRun.id}: ${CHANGES}`));
  assert.match(patch.progress.text, /continue on branch team\/featrun7 \(PR #7, do not open a new PR\)/);
  assert.match(patch.progress.text, /open findings/);
  assert.match(patch.progress.text, /push, then ask for review/);
  assert.deepEqual([list[0].status, list[0].owner], ["decided", undefined]);
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["skipped"]);
  assert.equal(f.updates.length, 1);
  assert.equal(f.started.length, 0);
});

test("an ended review run with no handoffs is recorded as ended without a verdict and handed back", async () => {
  const f = fakes({ prs: [pr(7, "b")], list: reviewing(), review: ended([]), factoryOn: on });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["handed back", "skipped"]);
  assert.match(f.updates[0][1].progress.text, new RegExp(`^review result #7 at ${sha("b")}: run ${reviewRun.id}: ended without a verdict`));
  assert.equal(f.updates[0][1].status, "decided");
});

test("a review run still running hands nothing back", async () => {
  const f = fakes({ prs: [pr(7, "b")], list: reviewing(), factoryOn: on });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["skipped"]);
  assert.deepEqual(f.updates, []);
});

test("an ended review run that approved the head merges and hands nothing back", async () => {
  const f = fakes({ prs: [pr(7, "b")], list: reviewing([{ by: "cursor#grok", text: `approved ${sha("b")}` }]), review: ended([{ seq: 1, from: "reviewer", to: "done", on: "reviewed", note: "approved" }]), factoryOn: on, gate: true });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["reviewed", "merged"]);
  assert.ok(f.updates.every(([, patch]) => !String(patch.progress?.text ?? "").startsWith("review result")));
});

test("shadow mode says it would hand back and writes nothing", async () => {
  const f = fakes({ policy: shadow, prs: [pr(7, "b")], list: reviewing(), review: ended([{ seq: 1, from: "reviewer", to: "done", on: "reviewed", note: CHANGES }]), factoryOn: on });
  const out = await f.sweep();
  assert.deepEqual(out.map((item) => item.action), ["would hand back", "skipped"]);
  assert.match(out[0].detail, /changes requested/);
  assert.deepEqual(f.updates, []);
});

test("with the factory off an ended review run hands nothing back", async () => {
  const f = fakes({ prs: [pr(7, "b")], list: reviewing(), review: ended([]), factoryOn: () => false });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["skipped"]);
  assert.deepEqual(f.updates, []);
});

test("an approved head whose review run ended with its findings still open goes back to a lane", async () => {
  const list = [{ id: "foo", status: "review", progress: [finding, { by: "claude#rev2", text: `approved ${sha("a")}` }, { by: "merge-sweep", text: `review started #7 at ${sha("a")}: run ${reviewRun.id} for open findings high f1` }] }];
  const f = fakes({ prs: [pr(7, "a")], list, review: ended([{ seq: 1, from: "reviewer", to: "done", on: "reviewed", note: CHANGES }]), factoryOn: on });
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["handed back"]);
  assert.equal(f.updates[0][1].status, "decided");
  assert.match(f.updates[0][1].progress.text, /continue on branch team\/featrun7/);
  assert.deepEqual((await f.sweep()).map((item) => item.action), ["blocked"]);
  assert.equal(f.updates.length, 1);
  assert.equal(f.started.length, 0);
});
