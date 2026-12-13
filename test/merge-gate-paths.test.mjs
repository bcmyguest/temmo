import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { githubForge, landPr } from "../lib/forge.ts";
import { mergeSweep } from "../lib/merge-sweep.ts";

// Every merge path runs the same harness gate before it merges: mergePr (test/land-harness-gate.test.mjs),
// the merge sweep and the forge provider. These tests cover the last two with a fake gate and a fake gh.
const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const sha = (c) => c.repeat(40);
const ok = (stdout = "", status = 0, stderr = "") => ({ status, stdout, stderr });
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const modified = (filename) => ({ filename, status: "modified", additions: 10, deletions: 0 });
const feature = (id) => ({ id, instances: { engineer: ["run:feat#engineer"], reviewer: ["run:feat#reviewer"] } });
const approval = (head = "a") => ({ by: "run:feat#reviewer", text: `approved ${sha(head)}` });
const heldEntry = (number = 7, head = "a") => ({ by: "land", text: `merge held #${number} at ${sha(head)}: waits for the operator` });
// The gate's stdout and exit: 0 merge, 10 operator (high risk), 20 wait, anything else an error.
const gateReply = (status, fields = {}, stderr = "") => ({
  status, stderr, stdout: JSON.stringify({ pr: 7, sha: sha("a"), level: "low", action: "merge", reason: "ok", ...fields }),
});
const HIGH = { level: "high", action: "operator", reason: "touches lib/land.ts" };

function fixture({ gate, task = {}, head = "a", n = 7 }) {
  const calls = [];
  const updates = [];
  const pr = { number: n, headRefName: `team/featrun${n}`, headRefOid: sha(head), isDraft: false, statusCheckRollup: green };
  const tasks = [{ id: "foo", progress: [approval(head)], ...task }];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === process.execPath) return gate(argv);
    if (file === "git" && argv[0] === "show") return ok(POLICY);
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify([pr]));
    if (file === "gh" && argv[0] === "api") return ok(JSON.stringify(modified("lib/foo.ts")));
    return ok();
  };
  const store = { list: () => tasks, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
  return { calls, updates, run, runOf: feature, tasks: store };
}
const sweepOnce = (f) => mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: f.run });
const actions = async (f) => (await sweepOnce(f)).map((item) => item.action);
const gateCalls = (f) => f.calls.filter((c) => c[0] === process.execPath);
const merges = (f) => f.calls.filter((c) => c[0] === "gh" && c[1] === "pr" && c[2] === "merge");

test("merge sweep: a low-risk gate lets the approved PR merge, and the gate runs first, for this head", async () => {
  const f = fixture({ gate: () => gateReply(0, { level: "low" }) });
  assert.deepEqual(await actions(f), ["merged"]);
  const [gate] = gateCalls(f);
  assert.ok(gate[1].endsWith("harness-core/bin/harness.mjs"), gate[1]);
  assert.deepEqual(gate.slice(2), ["gate", "7", "--sha", sha("a"), "--json"]);
  assert.ok(f.calls.indexOf(gate) < f.calls.findIndex((c) => c[0] === "gh" && c[1] === "pr" && c[2] === "merge"));
  assert.deepEqual(merges(f)[0], ["gh", "pr", "merge", "7", "--rebase", "--match-head-commit", sha("a")]);
});

test("merge sweep: a high-risk gate merges nothing and blocks the task on the Merge/Hold ask", async () => {
  const f = fixture({ gate: () => gateReply(10, HIGH) });
  assert.deepEqual(await actions(f), ["asked"]);
  assert.equal(merges(f).length, 0);
  assert.equal(f.updates.length, 1);
  const [id, patch] = f.updates[0];
  assert.equal(id, "foo");
  assert.equal(patch.status, "blocked");
  assert.equal(patch.ask.text, "Merge #7? risk high: touches lib/land.ts");
  assert.deepEqual(patch.ask.options, ["Merge", "Hold"]);
  assert.match(patch.progress.text, new RegExp(`merge held #7 at ${sha("a")}`));
});

test("merge sweep: a held high-risk head waits for the answer without asking again or running the gate", async () => {
  const question = { text: "Merge #7? risk high: touches lib/land.ts", by: "land", options: ["Merge", "Hold"] };
  const f = fixture({ gate: () => { throw new Error("the gate must not run while the ask is open"); }, task: { status: "blocked", question, progress: [approval(), heldEntry()] } });
  assert.deepEqual(await actions(f), ["held"]);
  assert.equal(f.updates.length, 0);
  assert.equal(gateCalls(f).length, 0);
});

test("merge sweep: the operator's Merge answer at this head merges a high-risk head", async () => {
  const question = { text: "Merge #7? risk high: touches lib/land.ts", by: "land", options: ["Merge", "Hold"], answer: { text: "Merge" } };
  const f = fixture({ gate: () => gateReply(10, HIGH), task: { status: "blocked", question, progress: [approval(), heldEntry()] } });
  assert.deepEqual(await actions(f), ["merged"]);
  assert.deepEqual(merges(f)[0], ["gh", "pr", "merge", "7", "--rebase", "--match-head-commit", sha("a")]);
});

test("merge sweep: the operator's Hold answer keeps a high-risk head held", async () => {
  const question = { text: "Merge #7? risk high: touches lib/land.ts", by: "land", options: ["Merge", "Hold"], answer: { text: "Hold" } };
  const f = fixture({ gate: () => gateReply(10, HIGH), task: { status: "blocked", question, progress: [approval(), heldEntry()] } });
  assert.deepEqual(await actions(f), ["held"]);
  assert.equal(merges(f).length, 0);
});

test("merge sweep: a gate error refuses the PR, merges nothing and writes nothing", async () => {
  const f = fixture({ gate: () => gateReply(2, {}, "harness gate: gh api statuses failed: boom\n") });
  const out = await sweepOnce(f);
  assert.deepEqual(out.map((item) => item.action), ["refused"]);
  assert.match(out[0].detail, /statuses failed: boom/);
  assert.equal(merges(f).length, 0);
  assert.equal(f.updates.length, 0);
});

test("merge sweep: a gate that is not ready (exit 20) waits and merges nothing", async () => {
  const f = fixture({ gate: () => gateReply(20, { level: null, action: "wait", reason: "no harness/review status at the head" }) });
  assert.deepEqual(await actions(f), ["waiting"]);
  assert.equal(merges(f).length, 0);
});

test("merge sweep: shadow mode logs would ask for a high-risk head and writes nothing", async () => {
  const shadow = POLICY.replace(/"mode": "\w+"/, '"mode": "shadow"');
  const f = fixture({ gate: () => gateReply(10, HIGH) });
  const out = await mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: async (file, argv) => (file === "git" && argv[0] === "show" ? ok(shadow) : f.run(file, argv)) });
  assert.deepEqual(out.map((item) => item.action), ["would ask"]);
  assert.equal(f.updates.length, 0);
  assert.equal(merges(f).length, 0);
});

// The forge provider: the gate runs before --auto is set, and a refused gate sets nothing.
const forgeGreen = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const forgePr = (over = {}) => ({ number: 9, headSha: sha("a"), approved: true, risk: "low", checks: forgeGreen, ...over });
function forgeRun(gate) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === process.execPath) return gate(argv);
    return ok("https://github.com/o/r/pull/9");
  };
  return { calls, run };
}
const autoCalls = (calls) => calls.filter((c) => c[0] === "gh" && c.includes("--auto"));

test("forge: a low-risk gate passes, and auto-merge is enabled after the gate, pinned to the head", async () => {
  const f = forgeRun(() => gateReply(0, { level: "low" }));
  assert.deepEqual(await landPr(githubForge(f.run, "/repo"), forgePr(), true), { action: "auto-merge", detail: "https://github.com/o/r/pull/9" });
  const gateAt = f.calls.findIndex((c) => c[0] === process.execPath);
  const autoAt = f.calls.findIndex((c) => c.includes("--auto"));
  assert.ok(gateAt >= 0 && gateAt < autoAt, "gate before --auto");
  assert.deepEqual(f.calls[autoAt], ["gh", "pr", "merge", "9", "--auto", "--rebase", "--match-head-commit", sha("a")]);
});

test("forge: a high-risk gate refuses, asks through the hold, and enables no auto-merge", async () => {
  const f = forgeRun(() => gateReply(10, HIGH));
  const asks = [];
  const out = await landPr(githubForge(f.run, "/repo", { hold: async (question) => { asks.push(question); } }), forgePr(), true);
  assert.equal(out.action, "refused");
  assert.match(out.reason, /waits for the operator: touches lib\/land.ts/);
  assert.deepEqual(asks, ["Merge #9? risk high: touches lib/land.ts"]);
  assert.equal(autoCalls(f.calls).length, 0);
});

test("forge: the operator's Merge answer at this head enables auto-merge past a high-risk gate", async () => {
  const f = forgeRun(() => gateReply(10, HIGH));
  const out = await landPr(githubForge(f.run, "/repo", { operatorMerge: true }), forgePr(), true);
  assert.equal(out.action, "auto-merge");
  assert.equal(autoCalls(f.calls).length, 1);
});

test("forge: a gate error refuses with its reason and enables no auto-merge", async () => {
  const f = forgeRun(() => gateReply(2, {}, "harness gate: gh api statuses failed: boom\n"));
  const out = await landPr(githubForge(f.run, "/repo"), forgePr(), true);
  assert.equal(out.action, "refused");
  assert.match(out.reason, /statuses failed: boom/);
  assert.equal(autoCalls(f.calls).length, 0);
});

test("forge: a gate that did not run (spawn error) refuses and enables no auto-merge", async () => {
  const f = forgeRun(() => { throw Object.assign(new Error("spawn node ENOENT"), { code: "ENOENT" }); });
  const out = await landPr(githubForge(f.run, "/repo"), forgePr(), true);
  assert.equal(out.action, "refused");
  assert.equal(autoCalls(f.calls).length, 0);
});
