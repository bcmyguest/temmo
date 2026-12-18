import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LandRefused, mergePr } from "../lib/land.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const exit = (status, stdout = "", stderr = "") => ({ status, stdout, stderr });
const CHECK = (conclusion, status = "COMPLETED") => ({ __typename: "CheckRun", status, conclusion });
const gateJson = (fields) => JSON.stringify({ pr: 7, sha: SHA, level: "low", action: "merge", reason: "ok", ...fields });

// A fake run: gh view answers green checks at SHA, gh merge succeeds, and the harness gate answers with gate().
function fakeRun(gate, { rollup = [CHECK("SUCCESS")], head = SHA } = {}) {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push({ file, argv, options });
    if (file === "gh" && argv[1] === "view") return ok(JSON.stringify({ state: "OPEN", headRefOid: head, statusCheckRollup: rollup }));
    if (file === "gh" && argv[1] === "merge") return ok();
    if (argv.includes("gate")) return gate(argv);
    throw new Error("unexpected call " + file + " " + argv.join(" "));
  };
  run.calls = calls;
  return run;
}
const gateCalls = (run) => run.calls.filter((c) => c.argv.includes("gate"));
const mergeCalls = (run) => run.calls.filter((c) => c.file === "gh" && c.argv[1] === "merge");

test("gate runs for the PR number and the head sha it was given, after the checks", async () => {
  const run = fakeRun(() => ok(gateJson()));
  await mergePr(7, SHA, { run, cwd: "/host" });
  const [gate] = gateCalls(run);
  assert.equal(gate.file, process.execPath);
  assert.ok(gate.argv[0].endsWith("harness-core/bin/harness.mjs"), gate.argv[0]);
  assert.deepEqual(gate.argv.slice(1), ["gate", "7", "--sha", SHA, "--json"]);
  assert.equal(gate.options.cwd, "/host");
  const order = run.calls.map((c) => (c === gate ? "gate" : c.file === "gh" && c.argv[1] === "merge" ? "merge" : "other"));
  assert.ok(order.indexOf("gate") > order.indexOf("other"), "gate after the view and checks");
  assert.ok(order.indexOf("gate") < order.indexOf("merge"), "gate before the merge");
});

// jev-debugger #39: the gate ran <repo>/harness-core/bin/harness.mjs, which only temmo's own checkout has.
test("gate runs temmo's own harness CLI whatever repo the PR is in", async () => {
  const run = fakeRun(() => ok(gateJson()));
  await mergePr(7, SHA, { run, cwd: "/home/x/other-repo" });
  const [gate] = gateCalls(run);
  assert.equal(gate.argv[0], path.join(ROOT, "harness-core", "bin", "harness.mjs"));
  assert.equal(gate.options.cwd, "/home/x/other-repo");
});

for (const level of ["low", "medium"]) {
  test(`gate exit 0 at ${level} risk merges as today`, async () => {
    const run = fakeRun(() => ok(gateJson({ level, reason: "low risk" })));
    assert.deepEqual(await mergePr(7, SHA, { run, cwd: "/host" }), { merged: true, number: 7 });
    assert.deepEqual(mergeCalls(run)[0].argv, ["pr", "merge", "7", "--rebase", "--match-head-commit", SHA]);
  });
}

test("gate high risk (exit 10) blocks the merge, holds with the question and refuses", async () => {
  const run = fakeRun(() => exit(10, gateJson({ level: "high", action: "operator", reason: "high risk waits for the operator" })));
  const asks = [];
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host", hold: async (question) => asks.push(question) }), LandRefused);
  assert.equal(mergeCalls(run).length, 0);
  assert.equal(asks.length, 1);
  assert.match(asks[0], /^Merge #7\? risk high: high risk waits for the operator/);
});

test("gate high risk without a hold still refuses and never merges", async () => {
  const run = fakeRun(() => exit(10, gateJson({ level: "high", action: "operator", reason: "touches lib/land.ts" })));
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), (err) => err instanceof LandRefused && /touches lib\/land.ts/.test(err.message));
  assert.equal(mergeCalls(run).length, 0);
});

test("an operator answer of Merge merges that exact sha at high risk", async () => {
  const run = fakeRun(() => exit(10, gateJson({ level: "high", action: "operator", reason: "high" })));
  const asks = [];
  assert.deepEqual(await mergePr(7, SHA, { run, cwd: "/host", operatorMerge: true, hold: async (q) => asks.push(q) }), { merged: true, number: 7 });
  assert.equal(asks.length, 0);
  assert.deepEqual(mergeCalls(run)[0].argv, ["pr", "merge", "7", "--rebase", "--match-head-commit", SHA]);
});

test("an operator answer of Merge does not override a gate that is not ready", async () => {
  const run = fakeRun(() => exit(20, gateJson({ level: null, action: "wait", reason: "no harness/review status at the head" })));
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host", operatorMerge: true }), LandRefused);
  assert.equal(mergeCalls(run).length, 0);
});

test("a head that moved after the gate looked is refused with the moved path", async () => {
  const run = fakeRun(() => exit(20, gateJson({ sha: OTHER, level: null, action: "wait", reason: "moved after you looked; reload and check its checks" })));
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), (err) => err instanceof LandRefused && /moved after you looked/.test(err.message));
  assert.equal(mergeCalls(run).length, 0);
});

test("a gate that is not ready (exit 20) refuses", async () => {
  const run = fakeRun(() => exit(20, gateJson({ level: null, action: "wait", reason: "the review is below the floor" })));
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), (err) => err instanceof LandRefused && /below the floor/.test(err.message));
  assert.equal(mergeCalls(run).length, 0);
});

test("a gate error (exit 2) fails closed with its reason", async () => {
  const run = fakeRun(() => exit(2, "", "harness gate: gh api statuses failed: boom\n"));
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), (err) => err instanceof LandRefused && /statuses failed: boom/.test(err.message));
  assert.equal(mergeCalls(run).length, 0);
});

test("a gate that did not run (spawn error) fails closed", async () => {
  const run = fakeRun(() => { throw Object.assign(new Error("spawn node ENOENT"), { code: "ENOENT" }); });
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), LandRefused);
  assert.equal(mergeCalls(run).length, 0);
});

test("a gate killed by a signal fails closed", async () => {
  const run = fakeRun(() => exit(null, "", ""));
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), LandRefused);
  assert.equal(mergeCalls(run).length, 0);
});

test("the gate is not run when the checks are not green", async () => {
  const run = fakeRun(() => ok(gateJson()), { rollup: [CHECK("FAILURE")] });
  await assert.rejects(mergePr(7, SHA, { run, cwd: "/host" }), LandRefused);
  assert.equal(gateCalls(run).length, 0);
});

test("harness gate refuses a --sha that is not a 40-hex head before it reads the PR", () => {
  const out = spawnSync(process.execPath, [path.join(ROOT, "harness-core/bin/harness.mjs"), "gate", "7", "--sha", "not-a-sha", "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(out.status, 2);
  assert.match(out.stderr, /usage: harness gate <pr-number> \[--sha <40-hex head>\]/);
});
