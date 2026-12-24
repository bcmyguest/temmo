import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep, parsePolicy, needsOperator, openFindings, NO_CHECKS_GRACE_MS } from "../lib/merge-sweep.ts";
import { addProgress, addTask } from "../lib/tasks.ts";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
// The shipped mode is live; each test pins the mode it checks.
const live = POLICY.replace(/"mode": "\w+"/, '"mode": "live"');
// The ask flow tested on existing tests, with noTap emptied so they still need a tap.
const strict = live.replace(/"noTap": \[[^\]]*\],/, '"noTap": [],');
const shadow = POLICY.replace(/"mode": "\w+"/, '"mode": "shadow"');
const sha = (c) => c.repeat(40);
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const added = (filename, lines = 10) => ({ filename, status: "added", additions: lines, deletions: 0 });
const modified = (filename, lines = 10) => ({ filename, status: "modified", additions: lines, deletions: 0 });

function fakes({ prs, policy = live, files = {}, tasks: list }) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "git" && argv[0] === "show") return { status: 0, stdout: policy, stderr: "" };
    if (file === "gh" && argv[1] === "list") return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    if (file === "gh" && argv[0] === "api") {
      const number = Number(/pulls\/(\d+)\/files/.exec(argv[2])[1]);
      return { status: 0, stdout: (files[number] ?? []).map((item) => JSON.stringify(item)).join("\n"), stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const updates = [];
  const tasks = { list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
  return { run, tasks, runOf: feature, calls, updates };
}
const feature = (id) => ({ id, instances: { engineer: ["run:feat#engineer"], reviewer: ["run:feat#reviewer"] } });
const pr = (n, c, extra = {}) => ({ number: n, headRefName: `team/featrun${n}`, headRefOid: sha(c), isDraft: true, statusCheckRollup: green, ...extra });
const approved = (id, c, { progress = [], ...extra } = {}) => ({ id, progress: [{ by: "run:feat#reviewer", text: `approved ${sha(c)}` }, ...progress], ...extra });
const actions = async (f) => (await mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: f.run })).map((item) => item.action);
const ran = (f, text) => f.calls.some((call) => call.join(" ") === text);

test("an approved low-risk PR on a green head merges by rebase on that head, and its task moves to done", async () => {
  const f = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts"), added("test/foo-new.test.mjs")] }, tasks: [approved("foo", "a")] });
  assert.deepEqual(await actions(f), ["merged"]);
  assert.ok(ran(f, "gh pr ready 7"));
  assert.ok(ran(f, `gh pr merge 7 --rebase --match-head-commit ${sha("a")}`));
  assert.equal(f.updates[0][1].status, "done");
});

test("a green head whose push run of a pull_request-only job was skipped merges and does not bounce", async () => {
  const skipped = { __typename: "CheckRun", name: "tla-tie", status: "COMPLETED", conclusion: "SKIPPED" };
  const f = fakes({ prs: [pr(7, "a", { statusCheckRollup: [...green, skipped] })], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a")] });
  assert.deepEqual(await actions(f), ["merged"]);
  assert.ok(!f.updates.some(([, patch]) => patch.status === "building"));
});

test("a merge GitHub refuses blocks that PR's task once per head and the sweep goes on to the next PR", async () => {
  const conflicted = (f) => {
    const run = f.run;
    f.run = async (file, argv) => {
      if (file === "gh" && argv[1] === "merge" && argv[2] === "7") { f.calls.push([file, ...argv]); return { status: 1, stdout: "", stderr: "GraphQL: Pull Request has merge conflicts (mergePullRequest)\n" }; }
      if (file === "git" && argv[0] === "merge-base") return { status: 1, stdout: "", stderr: "" };
      return run(file, argv);
    };
    return f;
  };
  const f = conflicted(fakes({ prs: [pr(7, "a"), pr(8, "b")], files: { 7: [modified("lib/foo.ts")], 8: [modified("lib/bar.ts")] }, tasks: [approved("foo", "a"), approved("bar", "b")] }));
  assert.deepEqual(await actions(f), ["refused", "merged"]);
  const text = `merge refused #7 at ${sha("a")}: GraphQL: Pull Request has merge conflicts (mergePullRequest); rebase onto main and push`;
  assert.deepEqual(f.updates[0], ["foo", { status: "blocked", progress: { by: "merge-sweep", text } }]);
  const again = conflicted(fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a", { progress: [{ by: "merge-sweep", text }] })] }));
  assert.deepEqual(await actions(again), ["refused"]);
  assert.deepEqual(again.updates, []);
});

test("shadow mode logs would merge, would ask and would withdraw and writes nothing; disabled does nothing", async () => {
  const f = fakes({ policy: shadow, prs: [pr(7, "a"), pr(8, "b"), pr(9, "c", { isDraft: false })], files: { 7: [modified("lib/foo.ts")], 8: [modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "a"), approved("bar", "b")] });
  assert.deepEqual(await actions(f), ["would merge", "would ask", "would withdraw"]);
  assert.equal(f.updates.length, 0);
  assert.equal(f.calls.some((call) => call[0] === "gh" && ["merge", "ready"].includes(call[2])), false);
  const off = fakes({ policy: POLICY.replace(/"mode": "\w+"/, '"mode": "disabled"'), prs: [pr(7, "a")], tasks: [approved("foo", "a")] });
  assert.deepEqual(await actions(off), []);
  assert.equal(off.calls.some((call) => call[0] === "gh"), false);
});

test("a PR that changes an existing test asks the operator on its task, and merges only after Merge on that head", async () => {
  const files = { 8: [modified("lib/foo.ts"), modified("test/foo.test.mjs")] };
  const first = fakes({ policy: strict, prs: [pr(8, "b")], files, tasks: [approved("foo", "b")] });
  assert.deepEqual(await actions(first), ["asked"]);
  assert.deepEqual(first.updates[0][1].ask.options, ["Merge", "Hold"]);
  assert.match(first.updates[0][1].ask.text, /existing tests/);
  const question = { text: first.updates[0][1].ask.text, answer: { text: "Merge" } };
  assert.deepEqual(await actions(fakes({ policy: strict, prs: [pr(8, "b")], files, tasks: [approved("foo", "b", { question })] })), ["merged"]);
  assert.deepEqual(await actions(fakes({ policy: strict, prs: [pr(8, "b")], files, tasks: [approved("foo", "b", { question: { ...question, answer: { text: "Hold" } } })] })), ["held"]);
});

test("a push re-checks the PR: a ready PR without approval for its new head goes back to draft; an old Merge answer carries over only while the reasons stay within it", async () => {
  const withdrawn = fakes({ prs: [pr(8, "c", { isDraft: false })], tasks: [approved("foo", "b")] });
  // The task holds an approval of the old head b, so the sweep also asks for a review of head c (once per head).
  assert.deepEqual(await actions(withdrawn), ["review asked", "withdrawn"]);
  assert.ok(ran(withdrawn, "gh pr ready 8 --undo"));
  const question = { text: `Merge #8 (${sha("b").slice(0, 12)})? It touches CI or workflows.`, answer: { text: "Merge" } };
  const same = fakes({ prs: [pr(8, "c")], files: { 8: [modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "c", { question })] });
  assert.deepEqual(await actions(same), ["merged"]);
  const wider = fakes({ prs: [pr(8, "c")], files: { 8: [modified(".github/workflows/ci.yml"), modified("runner/runner.ts")] }, tasks: [approved("foo", "c", { question })] });
  assert.deepEqual(await actions(wider), ["asked"]);
  const otherPr = fakes({ prs: [pr(9, "c")], files: { 9: [modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "c", { question })] });
  assert.deepEqual(await actions(otherPr), ["asked"]);
  const held = fakes({ prs: [pr(8, "c")], files: { 8: [modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "c", { question: { ...question, answer: { text: "Hold" } } })] });
  assert.deepEqual(await actions(held), ["asked"]);
});

test("reasons on the policy's noTap list merge without a tap and say so on the task; any other reason still asks", async () => {
  const f = fakes({ prs: [pr(8, "b")], files: { 8: [modified("lib/foo.ts"), modified("test/foo.test.mjs"), modified("lib/config.ts")] }, tasks: [approved("foo", "b")] });
  assert.deepEqual(await actions(f), ["merged"]);
  assert.equal(f.updates[0][1].progress.text, `merged #8 at ${sha("b")} without a tap: existing tests, config defaults`);
  const mixed = fakes({ prs: [pr(8, "b")], files: { 8: [modified("test/foo.test.mjs"), modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "b")] });
  assert.deepEqual(await actions(mixed), ["asked"]);
  assert.equal(mixed.updates[0][1].ask.text, `Merge #8 (${sha("b").slice(0, 12)})? It touches CI or workflows.`);
  const none = fakes({ policy: strict, prs: [pr(8, "b")], files: { 8: [modified("test/foo.test.mjs")] }, tasks: [approved("foo", "b")] });
  assert.deepEqual(await actions(none), ["asked"]);
});

test("an open finding at or above blockSeverity blocks; only a reviewer clears it, the engineer cannot", async () => {
  const progress = [
    { by: "run:feat#reviewer", text: "finding high r1: the retry loop never ends" },
    { by: "run:feat#reviewer", text: "finding low r2: rename x" },
    { by: "run:feat#engineer", text: "resolved r1" },
  ];
  const blocked = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a", { progress })] });
  const out = await mergeSweep({ cwd: "/repo", tasks: blocked.tasks, runOf: blocked.runOf, run: blocked.run });
  assert.deepEqual(out.map((item) => [item.action, item.detail]), [["blocked", "open findings: high r1"]]);
  const cleared = [...progress, { by: "run:feat#reviewer", text: "resolved r1" }];
  assert.deepEqual(await actions(fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a", { progress: cleared })] })), ["merged"]);
  assert.deepEqual(openFindings({ progress }, "low", new Set(["run:feat#reviewer"])), ["high r1", "low r2"]);
});

test("a long finding whose stored continuation starts with resolved <id> stays open", () => {
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "foo", title: "Foo" }, 1);
  addProgress(doc, "foo", { by: "run:feat#reviewer", text: `finding high r1: ${"word ".repeat(96)}resolved r1 is claimed too early here` }, 1);
  const progress = doc.tasks[0].progress;
  assert.match(progress[1].text, /^resolved r1/);
  assert.deepEqual(openFindings({ progress }, "low", new Set(["run:feat#reviewer"])), ["high r1"]);
});

const twoReviewers = (id) => ({ id, instances: { engineer: ["run:feat#engineer"], reviewer: ["run:feat#reviewer2"] }, failovers: [{ role: "reviewer", index: 0, replaced: "run:feat#reviewer" }] });
const raised = [{ by: "run:feat#reviewer", text: "finding medium f1: the cache never expires" }];

test("a finding one reviewer raised clears when another reviewer of the same run resolves it", async () => {
  const progress = [...raised, { by: "run:feat#reviewer2", text: "resolved f1" }];
  assert.deepEqual(openFindings({ progress }, "low", new Set(["run:feat#reviewer", "run:feat#reviewer2"])), []);
  const f = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a", { progress })] });
  f.runOf = twoReviewers;
  assert.deepEqual(await actions(f), ["merged"]);
});

test("a resolved from a session outside the run's reviewers clears nothing", () => {
  const progress = [...raised, { by: "run:feat#engineer", text: "resolved f1" }, { by: "claude#stranger", text: "resolved f1" }];
  assert.deepEqual(openFindings({ progress }, "low", new Set(["run:feat#reviewer", "run:feat#reviewer2"])), ["medium f1"]);
});

test("an approved head blocked on open findings tells its approver once per head", async () => {
  const progress = [...raised, { by: "run:feat#reviewer2", text: `approved ${sha("a")}` }];
  const told = [];
  const notify = async (address, text) => { told.push([address, text]); };
  const first = fakes({ prs: [pr(7, "a")], tasks: [{ id: "foo", progress }] });
  const out = await mergeSweep({ cwd: "/repo", tasks: first.tasks, runOf: twoReviewers, run: first.run, notify });
  assert.deepEqual(out.map((item) => [item.action, item.detail]), [["blocked", "open findings: medium f1, told run:feat#reviewer2"]]);
  assert.equal(told.length, 1);
  assert.equal(told[0][0], "run:feat#reviewer2");
  assert.match(told[0][1], /PR #7 is approved at aaaaaaaaaaaa but blocked on open findings medium f1 raised by run:feat#reviewer\./);
  assert.equal(first.updates.length, 1);
  const again = fakes({ prs: [pr(7, "a")], tasks: [{ id: "foo", progress: [...progress, first.updates[0][1].progress] }] });
  const second = await mergeSweep({ cwd: "/repo", tasks: again.tasks, runOf: twoReviewers, run: again.run, notify });
  assert.deepEqual(second.map((item) => [item.action, item.detail]), [["blocked", "open findings: medium f1"]]);
  assert.equal(told.length, 1);
  assert.deepEqual(again.updates, []);
});

test("shadow mode tells no approver about open findings and writes nothing", async () => {
  const told = [];
  const f = fakes({ policy: shadow, prs: [pr(7, "a")], tasks: [{ id: "foo", progress: [...raised, { by: "run:feat#reviewer2", text: `approved ${sha("a")}` }] }] });
  const out = await mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: twoReviewers, run: f.run, notify: async (...args) => { told.push(args); } });
  assert.deepEqual(out.map((item) => [item.action, item.detail]), [["blocked", "open findings: medium f1, would tell run:feat#reviewer2"]]);
  assert.deepEqual(told, []);
  assert.deepEqual(f.updates, []);
});

test("pending checks wait, non-team branches are ignored, and the policy comes from origin/main", async () => {
  const f = fakes({ prs: [pr(9, "d", { statusCheckRollup: [{ status: "IN_PROGRESS" }] }), { ...pr(10, "e"), headRefName: "feat/x" }], tasks: [approved("foo", "d")] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: f.run })).map((item) => [item.pr, item.action]), [[9, "waiting"]]);
  assert.ok(ran(f, "git show origin/main:.temmo/factory/merge-policy.json"));
});

test("the shipped policy guards itself, the runner, the bus, oncebitten, CI, goldens, sandbox code, renames from guarded paths and big diffs", () => {
  const policy = parsePolicy(POLICY);
  for (const file of [".temmo/factory/merge-policy.json", ".ai-collab/factory/merge-policy.json", "runner/runner.ts", "lib/bus.ts", ".oncebitten/rules/x.yaml", ".github/workflows/ci.yml", "test/golden/surfaces/cli.json", "lib/sandbox.ts", "lib/approvals.ts", "lib/config.ts"]) {
    assert.notDeepEqual(needsOperator(policy, [modified(file)]), [], file);
  }
  assert.deepEqual(needsOperator(policy, [modified("lib/foo.ts"), modified("docs/x.md"), added("test/new.test.mjs")]), []);
  assert.deepEqual(needsOperator(policy, [{ filename: "lib/moved.ts", previous_filename: "runner/old.ts", status: "renamed", additions: 0, deletions: 0 }]), ["the runner"]);
  assert.deepEqual(needsOperator(policy, [{ filename: "test/renamed.test.mjs", previous_filename: "test/old.test.mjs", status: "renamed", additions: 0, deletions: 0 }]), ["existing tests"]);
  assert.deepEqual(needsOperator(policy, [modified("lib/foo.ts", 801)]), ["801 lines (cap 800)"]);
  assert.deepEqual(needsOperator(policy, Array.from({ length: 26 }, (_, i) => modified(`lib/f${i}.ts`, 1))), ["26 files (cap 25)"]);
  assert.deepEqual(needsOperator({ ...policy, only: ["docs/**"] }, [modified("docs/a.md"), modified("lib/foo.ts")]), ["paths outside the only list"]);
  assert.throws(() => parsePolicy('{"mode":"yolo"}'), /disabled, shadow, live/);
});

test("the factory tick is off until defaults.json says factory: true, then sweeps and starts the factory", async (t) => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { factoryTick } = await import("../lib/factory-tick.ts");
  const home = mkdtempSync(join(tmpdir(), "factory-tick-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, TEMMO_STATE_DIR: join(home, "state") };
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const runner = { startPattern: async (input) => ({ status: 201, body: { id: "fac0001", status: "running", input } }), get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  const f = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a")] });
  assert.deepEqual(await factoryTick({ cfg, root: "/repo", runner, env, run: f.run, tasks: f.tasks }), ['skipped: factory is off; set "factory": true in defaults.json to run it']);
  assert.equal(f.calls.length, 0);
  const root = mkdtempSync(join(tmpdir(), "factory-root-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo"), { recursive: true });
  writeFileSync(join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo", "featrun7.json"), JSON.stringify(feature("featrun7")));
  writeFileSync(join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ factory: true }));
  assert.match((await factoryTick({ cfg, root, runner, env, run: f.run, tasks: f.tasks }))[0], /^skipped: no mission file MISSION.md/);
  mkdirSync(join(root, ".temmo", "factory"), { recursive: true });
  writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ mission: "docs/VISION.md" }));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "VISION.md"), "# Vision\n");
  let started;
  const seen = { ...runner, startPattern: async (input) => { started = input; return runner.startPattern(input); } };
  assert.deepEqual(await factoryTick({ cfg, root, runner: seen, env, run: f.run, tasks: f.tasks }), ["sweep: #7 merged (foo): low risk", "started: run fac0001"]);
  assert.match(started.task, /Mission file: docs\/VISION.md\.$/);
  writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ mission: "../etc/passwd" }));
  await assert.rejects(factoryTick({ cfg, root, runner, env, run: f.run, tasks: f.tasks }), /repo-relative/);
});

test("an approved head with no checks merges once the approval is 15 minutes old", async () => {
  const at = 1_000_000;
  const tasks = () => [approved("foo", "f", { progress: [] })].map((task) => ({ ...task, progress: task.progress.map((entry) => ({ ...entry, at })) }));
  const files = { 11: [modified("lib/foo.ts")] };
  const run = (now, list = tasks()) => {
    const f = fakes({ prs: [pr(11, "f", { statusCheckRollup: [] })], files, tasks: list });
    return mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: f.run, now }).then((out) => out.map((item) => [item.action, item.detail]));
  };
  assert.deepEqual(await run(at + NO_CHECKS_GRACE_MS - 1), [["waiting", "checks none"]]);
  assert.deepEqual((await run(at + NO_CHECKS_GRACE_MS)).map(([action]) => action), ["merged"]);
  assert.deepEqual(await run(at + NO_CHECKS_GRACE_MS, [approved("foo", "f")]), [["waiting", "checks none"]]);
  const failed = fakes({ prs: [pr(11, "f", { statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }] })], files, tasks: tasks() });
  const out = await mergeSweep({ cwd: "/repo", tasks: failed.tasks, runOf: failed.runOf, run: failed.run, now: at + NO_CHECKS_GRACE_MS });
  assert.ok(!out.some((item) => item.action === "merged"));
});
