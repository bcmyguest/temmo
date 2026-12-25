// The factory's open PR cap (lib/factory-pr-cap.ts): the tick saves the waiting team PRs, and a factory session's claim of new work is refused at the cap.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { sessionLabel } from "../lib/config.ts";
import { PR_CAP_FRESH_MS, prCapFile, prCapHeld } from "../lib/factory-pr-cap.ts";
import { idleLaneFile, wakeIdleLanes } from "../lib/factory-stall.ts";
import { maxOpenPrs, reconcileBoard } from "../lib/factory-tick.ts";
import { mergeSweep } from "../lib/merge-sweep.ts";
import { processStart } from "../lib/process.ts";
import { updateTask } from "../lib/surfaces/task-view.ts";
import { task as taskCli } from "../lib/task-cli.ts";
import { busTaskCall } from "../lib/task-route.ts";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const POLICY = JSON.parse(readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8"));
const NATIVE = "lane-native";
const LANE = `claude#${sessionLabel(NATIVE)}`;
const PM = "claude#cccccccccccccccc";
const ENGINEER = "claude#dddddddddddddddd";
const OUTSIDER = "claude#eeeeeeeeeeeeeeee";
const pr = (number, headRefName = `team/run${number}`) => ({ number, url: `https://github.com/o/r/pull/${number}`, state: "OPEN", isDraft: false, headRefName, updatedAt: new Date().toISOString(), title: `PR ${number}`, files: [{ path: `f${number}` }] });
const FIVE = [1, 2, 3, 4, 5].map((n) => pr(n));

function setup(t) {
  const home = tempDir(t, "temmo-pr-cap-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  const root = join(home, "repo");
  mkdirSync(join(root, ".temmo", "factory"), { recursive: true });
  const runs = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(runs, { recursive: true });
  const saveRun = (run) => writeFileSync(join(runs, `${run.id}.json`), JSON.stringify({ startedAt: 1, status: "running", pattern: run.name, definition: { name: run.name, roles: [], handoffs: [] }, ...run }));
  saveRun({ id: "fac0001", name: "factory", instances: { pm: [PM], lane: [LANE], feature: ["run:feat001"] } });
  saveRun({ id: "feat001", name: "feature", instances: { engineer: [ENGINEER] } });
  saveRun({ id: "other01", name: "feature", instances: { engineer: [OUTSIDER] } });
  const doc = { v: 1, tasks: [] };
  for (const id of ["fresh", "fresh-2", "has-pr"]) addTask(doc, { id, title: id, status: "decided" }, 1);
  addTask(doc, { id: "under-way", title: "under-way", status: "building" }, 1);
  doc.tasks.find((task) => task.id === "has-pr").progress.push({ at: 1, by: LANE, text: "opened PR #3" });
  doc.tasks.find((task) => task.id === "under-way").owner = LANE;
  const file = taskStoreFile("demo", env);
  writeStore(file, doc);
  const tasks = createFileBackend(file);
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const sent = [];
  const alerts = [];
  // One board reconcile with this PR list; null makes gh fail, and no mode makes the merge policy unreadable.
  const tick = (prs, { now = Date.now(), wake = true, mode, during } = {}) => reconcileBoard({
    cfg, root, tasks, now, wake, runner: { sessions: async () => ({ status: 500 }) },
    run: async (file, argv) => (argv[0] === "show" && await during?.(), file === "gh" && argv[1] === "list" ? { status: prs ? 0 : 1, stdout: JSON.stringify(prs), stderr: "HTTP 502" } : mode && argv[0] === "show" ? { status: 0, stdout: JSON.stringify({ ...POLICY, mode }), stderr: "" } : { status: 1, stdout: "", stderr: "" }),
    notify: async (address, text) => { sent.push([address, text]); },
    alert: async (text) => { alerts.push(text); },
  });
  const claim = (address, id, extra = {}) => updateTask({ ...cfg, peer: "claude", session: address.split("#")[1] }, { id, owner: address, status: "building", ...extra }, env);
  const update = (address, id, args) => updateTask({ ...cfg, peer: "claude", session: address.split("#")[1] }, { id, ...args }, env);
  return { env, root, cfg, tasks, sent, alerts, tick, claim, update, saveRun, runs };
}

test("at the cap a lane or its feature run cannot start a new task, and the refusal writes nothing", async (t) => {
  const { cfg, env, tasks, tick, claim } = setup(t);
  await tick(FIVE.slice(1));
  await claim(LANE, "fresh-2");
  await tick(FIVE);
  await assert.rejects(claim(LANE, "fresh", { progress: "mine" }), /5 factory PRs are open \(cap 5\).*#3 \(has-pr\).*Every task without an open PR is refused/);
  await assert.rejects(claim(ENGINEER, "fresh"), /task fresh waits/);
  await assert.rejects(claim(LANE, "brand-new", { create: true }), /task brand-new waits/);
  const lane = { ...cfg, peer: "claude", session: LANE.split("#")[1] };
  await assert.rejects(updateTask(lane, { id: "fresh", status: "building" }, env), /task fresh waits/, "status alone is no way around");
  const err = [];
  assert.notEqual(await taskCli(["set", "fresh", "status=building"], { env, cfg: lane, out: { write() {} }, err: { write: (text) => err.push(text) } }), 0);
  assert.match(err.join(""), /task fresh waits/);
  assert.deepEqual([tasks.get("fresh").status, tasks.get("fresh").owner, tasks.get("fresh").progress.length], ["decided", undefined, 0]);
});

test("at the cap a task with an open PR and work under way go on", async (t) => {
  const { tasks, tick, claim } = setup(t);
  await tasks.update("fresh-2", { progress: { by: "factory-tick", text: "claim it and continue from that run's team/run5 branch and PR" } });
  await tick(FIVE);
  await claim(LANE, "has-pr");
  await claim(LANE, "fresh-2");
  await claim(LANE, "under-way");
  assert.deepEqual(["has-pr", "fresh-2", "under-way"].map((id) => tasks.get(id).owner), [LANE, LANE, LANE]);
});

test("claims by the operator or a session outside the factory pass at the cap", async (t) => {
  const { tasks, tick, claim } = setup(t);
  await tick(FIVE);
  await claim(OUTSIDER, "fresh");
  await claim("codex#ffffffffffffffff", "fresh-2");
  assert.deepEqual([tasks.get("fresh").owner, tasks.get("fresh-2").owner], [OUTSIDER, "codex#ffffffffffffffff"]);
});

test("PRs of dependabot and people, and settled team PRs, do not count", async (t) => {
  const { cfg, tick, claim } = setup(t);
  await tick([...FIVE.slice(1), pr(6, "dependabot/npm/x"), pr(7, "fix/by-hand"), { ...pr(8), state: "MERGED" }, { ...pr(9), state: "CLOSED" }]);
  assert.equal(prCapHeld(cfg), undefined);
  await claim(LANE, "fresh");
});

test("the PM hears once per change that the cap holds and once that it lifted; claiming then resumes", async (t) => {
  const { cfg, tasks, sent, tick, claim } = setup(t);
  const caps = () => sent.splice(0).filter(([, text]) => /open PR cap/.test(text));
  await tick(FIVE);
  const [[address, text], ...more] = caps();
  assert.deepEqual([address, more.length], [PM, 0]);
  assert.match(text, /cap holds: 5 team PRs wait \(cap 5\): #1 \(team\/run1\), #2 \(team\/run2\), #3 \(has-pr\)/);
  await tick(FIVE);
  assert.deepEqual(caps(), [], "the same PRs are not told twice");
  await tick([...FIVE, pr(6)]);
  assert.match(caps()[0][1], /6 team PRs wait/);
  writeFileSync(idleLaneFile(cfg), JSON.stringify({ [LANE]: Date.now() }));
  await assert.rejects(claim(LANE, "fresh"), /waits/);
  await tick(FIVE.slice(1), { wake: false });
  assert.deepEqual(caps(), [], "a draining factory invites no claims");
  assert.equal(existsSync(idleLaneFile(cfg)), false, "a lane woken for capped work can be woken again at once");
  await tick(FIVE.slice(1));
  assert.match(caps()[0][1], /cap lifted: 4 team PRs wait/);
  await tick(FIVE.slice(1));
  assert.deepEqual(caps(), []);
  await claim(LANE, "fresh");
  assert.equal(tasks.get("fresh").owner, LANE);
});

test("at the cap the tick announces no new claimable work", async (t) => {
  const { tasks, sent, tick } = setup(t);
  await tasks.update("under-way", { status: "done" });
  await tasks.update("fresh", { status: "blocked", block: "under-way" });
  await tick(FIVE);
  assert.equal(tasks.get("fresh").status, "decided");
  assert.deepEqual(sent.filter(([, text]) => /claimable \(closed/.test(text)), []);
});

test("idle lanes are woken only for tasks the cap lets them claim", async (t) => {
  const { cfg, tasks } = setup(t);
  const sent = [];
  const wake = (claimable) => wakeIdleLanes({
    cfg, tasks, claimable, thresholdMs: 1, owned: [{ address: PM, status: "idle", run: null }], runs: [{ id: "r", status: "running", definition: { name: "factory" }, instances: { lane: [PM] } }],
    notify: async (_address, text) => { sent.push(text); },
  });
  assert.deepEqual(await wake(() => false), []);
  await wake((task) => task.id === "has-pr");
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^1 decided task\(s\) wait with no lane: has-pr\./);
});

test("an unreadable PR list keeps the last count for an hour, then holds nothing", async (t) => {
  const { cfg, tick, claim } = setup(t);
  const start = Date.now() - PR_CAP_FRESH_MS;
  await tick(FIVE, { now: start });
  const lines = await tick(null, { now: start + 60_000 });
  assert.ok(lines.some((line) => /PR reconcile skipped: gh pr list failed/.test(line)), lines.join("\n"));
  assert.ok(prCapHeld(cfg, start + PR_CAP_FRESH_MS - 1));
  assert.equal(prCapHeld(cfg, start + PR_CAP_FRESH_MS), undefined);
  await claim(LANE, "fresh");
});

test("a project whose PR list was never read holds no claim", async (t) => {
  const { tick, claim } = setup(t);
  await tick(null);
  await claim(LANE, "fresh");
});

test("factory.json maxOpenPrs sets the cap", async (t) => {
  const { root, tick, claim } = setup(t);
  const write = (value) => writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ maxOpenPrs: value }));
  assert.equal(maxOpenPrs(root), 5);
  write(2);
  assert.equal(maxOpenPrs(root), 2);
  await tick(FIVE.slice(0, 2));
  await assert.rejects(claim(LANE, "fresh"), /cap 2/);
  for (const bad of [0, 2.5, "five"]) { write(bad); assert.throws(() => maxOpenPrs(root), /maxOpenPrs must be a positive whole number/); }
});

test("a sandboxed lane's claim through the bus is refused with the waiting PRs", async (t) => {
  const { cfg, env, tasks, tick } = setup(t);
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([{ root: join(env.HOME, "repo"), project: "demo" }]));
  const registry = join(cfg.stateDir, "demo", "registry");
  mkdirSync(registry, { recursive: true });
  writeFileSync(join(registry, `${LANE}.json`), JSON.stringify({ id: LANE, sessionId: NATIVE, cwd: "/sandbox", harness: "claude", event: "owned", sandbox: true, seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid) }));
  const bus = createBusServer({ store: openMemoryStore(), token: "tok", tasks: { env } });
  const url = await bus.listen();
  t.after(() => bus.close());
  await tick(FIVE);
  const claim = (id) => busTaskCall({ url, token: "tok", project: "demo", peer: "claude" }, "update", { session: LANE.split("#")[1], id, owner: LANE, status: "building" });
  await assert.rejects(claim("fresh"), /task fresh waits: 5 factory PRs are open/);
  await claim("has-pr");
  assert.deepEqual([tasks.get("fresh").status, tasks.get("has-pr").owner], ["decided", LANE]);
});

test("a task whose open PR is on any branch stays claimable, and that PR does not count", async (t) => {
  const { cfg, tasks, tick, claim } = setup(t);
  await tasks.update("fresh", { progress: { by: LANE, text: "PR #7" } });
  await tick([...FIVE, pr(7, "fix/by-hand")]);
  assert.equal(prCapHeld(cfg).waiting.length, 5);
  await claim(LANE, "fresh");
});

test("every task that names an open PR stays claimable at the cap, and one that names none is refused", async (t) => {
  // Each pair is the note of the PR's own task, then the note of a started task that names the same PR.
  for (const [own, other] of [
    ["opened PR #5", "stacked on PR #5"],
    ["opened https://github.com/o/r/pull/5", "stacked on https://github.com/o/r/pull/5"],
    ["continue from that run's team/run5 branch and PR", "base branch team/run5"],
  ]) {
    const { tasks, tick, claim } = setup(t);
    await claim(LANE, "fresh-2");
    await tasks.update("fresh-2", { status: "decided", owner: null, progress: { by: LANE, text: other } });
    await tasks.update("fresh", { progress: { by: "factory-tick", text: own } });
    await tasks.add({ id: "unrelated", title: "unrelated", status: "decided" });
    await tasks.update("unrelated", { progress: { by: PM, text: "like PR #50" } });
    await tick(FIVE);
    await claim(LANE, "fresh");
    await claim(LANE, "fresh-2");
    await assert.rejects(claim(LANE, "unrelated"), /waits/);
  }
});

const LATE_MENTIONS = {
  "a new note": async ({ update, claim }) => { await update(LANE, "fresh", { progress: "fix PR #3" }); await claim(LANE, "fresh"); },
  "a new task's title": async ({ update, claim }) => { await update(PM, "new-fix", { create: true, title: "Fix the failing check on PR #3", status: "decided" }); await claim(LANE, "new-fix"); },
  "the claim's note": ({ claim }) => claim(LANE, "fresh", { progress: "continuing PR #3" }),
  "the claim's note, by a person's branch": ({ claim }) => claim(LANE, "fresh", { progress: "continuing on fix/by-hand" }),
  "a task created by the claim": ({ claim }) => claim(LANE, "made-now", { create: true, title: "Rebase PR #4" }),
  "a detail set by the CLI claim": async ({ cfg, env }) => assert.equal(await taskCli(["set", "fresh", "detail=finish PR #3", "status=building"], { env, cfg: { ...cfg, peer: "claude", session: LANE.split("#")[1] }, out: { write() {} }, err: { write() {} } }), 0),
};
for (const [route, run] of Object.entries(LATE_MENTIONS)) test(`a task that names an open PR only after the last tick is claimable at the cap: ${route}`, async (t) => {
  const made = setup(t);
  await made.tick([...FIVE, pr(7, "fix/by-hand")]);
  await run(made);
  await assert.rejects(made.claim(LANE, "fresh-2", { progress: "after PR #8" }), /waits/, "PR 8 is not on the saved list");
});

test("every common way to write a PR number names it, and a longer number does not", async (t) => {
  const { tasks, tick, claim } = setup(t);
  await tick(FIVE);
  const named = ["PR3", "PR-3", "pr 3", "PRs 3 and 4", "PRs #3", "pull request 3", "Pull Requests 3, 4", "pull request #3", "#3."];
  for (const [index, text] of [...named, "PR30", "PR-30", "PRs 30", "pull request 30", "#30", "https://github.com/o/r/pull/30", "3"].entries()) {
    const id = `wording-${index}`;
    await tasks.add({ id, title: id, detail: `fix ${text}`, status: "decided" });
    if (index < named.length) await claim(LANE, id);
    else await assert.rejects(claim(LANE, id), /waits/, text);
  }
});

test("a cap file without the open PR list, or with a broken one, still holds and exempts its saved tasks", async (t) => {
  const { cfg, tasks, tick, claim } = setup(t);
  await tick(FIVE);
  const saved = JSON.parse(readFileSync(prCapFile(cfg), "utf8"));
  for (const open of [undefined, null, 7, [null, {}, { number: 3 }]]) {
    writeFileSync(prCapFile(cfg), JSON.stringify({ ...saved, open }));
    await assert.rejects(claim(LANE, "fresh"), /waits/);
    await claim(LANE, "has-pr");
    await tasks.update("has-pr", { status: "decided", owner: null });
  }
});

test("a task removed while the tick runs does not end the tick", async (t) => {
  const { tasks, tick } = setup(t);
  await tasks.update("fresh", { status: "review", progress: { by: LANE, text: "PR #9" } });
  const lines = await tick([...FIVE, { ...pr(9), state: "CLOSED" }], { mode: "live", during: () => tasks.list().some((task) => task.id === "fresh") && tasks.remove("fresh") });
  assert.ok(lines.some((line) => /^decided: fresh /.test(line)), lines.join("\n"));
  assert.equal(tasks.list().some((task) => task.id === "fresh"), false);
});

test("a task the merge sweep hands back can be claimed at the cap by another lane", async (t) => {
  const { root, tasks, tick, claim, saveRun } = setup(t);
  const lane2 = "claude#1111111111111111";
  saveRun({ id: "fac0001", name: "factory", instances: { pm: [PM], lane: [LANE, lane2], feature: ["run:feat001"] } });
  const head = "a".repeat(40);
  const reviewed = { ...pr(5), headRefOid: head, statusCheckRollup: [], isDraft: true };
  await tasks.update("fresh", { progress: { by: PM, text: "start after PR #5 lands" } }, 10);
  await claim(LANE, "fresh-2");
  await tasks.update("fresh-2", { status: "review", progress: { by: "merge-sweep", text: `review started #5 at ${head}: run review01` } });
  const run = async (file, argv) => file === "gh" && argv[1] === "list" ? { status: 0, stdout: JSON.stringify([reviewed]), stderr: "" }
    : argv[0] === "show" ? { status: 0, stdout: JSON.stringify({ ...POLICY, mode: "live" }), stderr: "" } : { status: 1, stdout: "", stderr: "" };
  const actions = await mergeSweep({ cwd: root, tasks, run, runOf: (id) => (id === "review01" ? { id, status: "done", handoffs: [{ note: "fix the test" }] } : undefined), factoryOn: () => true });
  assert.ok(actions.some((item) => item.action === "handed back"), JSON.stringify(actions));
  assert.deepEqual([tasks.get("fresh-2").status, tasks.get("fresh-2").owner], ["decided", undefined]);
  await tick(FIVE);
  await claim(lane2, "fresh-2");
});

test("the PM hears of started work the tick unblocks at the cap", async (t) => {
  const { tasks, sent, tick, claim, update } = setup(t);
  await claim(LANE, "fresh");
  await update(LANE, "fresh", { status: "blocked", block_on: "fresh-2" });
  await tick(FIVE);
  sent.length = 0;
  await tasks.update("fresh-2", { status: "done" });
  await tick(FIVE);
  assert.ok(sent.some(([address, text]) => address === PM && /made 1 decided task\(s\) claimable .*: fresh\. /.test(text)), JSON.stringify(sent));
  await claim(LANE, "fresh");
});

test("a task building before the cap shipped can be blocked and resumed at the cap", async (t) => {
  const { tasks, tick, claim, update } = setup(t);
  await tick(FIVE);
  assert.equal(tasks.get("under-way").started, undefined);
  await update(LANE, "under-way", { status: "blocked" });
  await claim(LANE, "under-way");
});

test("the operator hears once about an unchanged list across a tick with no live factory run", async (t) => {
  const { alerts, tick, saveRun } = setup(t);
  const factory = { id: "fac0001", name: "factory", instances: { pm: [PM], lane: [LANE] } };
  await tick(FIVE, { mode: "shadow" });
  saveRun({ ...factory, status: "done" });
  await tick(FIVE, { mode: "shadow" });
  saveRun(factory);
  await tick(FIVE, { mode: "shadow" });
  assert.equal(alerts.length, 1);
  await tick([...FIVE, pr(6)], { mode: "shadow" });
  assert.equal(alerts.length, 2);
});

test("started work resumes at the cap for its owner and its feature run, after the tick unblocks it too", async (t) => {
  const { tasks, tick, claim, update, saveRun } = setup(t);
  const lane2 = "claude#1111111111111111";
  const engineer2 = "claude#2222222222222222";
  saveRun({ id: "fac0001", name: "factory", instances: { pm: [PM], lane: [LANE, lane2], feature: ["run:feat001", "run:feat002"] } });
  saveRun({ id: "feat002", name: "feature", instances: { engineer: [engineer2] } });
  await tick(FIVE.slice(1));
  await claim(LANE, "fresh");
  await update(LANE, "fresh", { status: "blocked", block_on: "fresh-2" });
  await tick(FIVE);
  await assert.rejects(update(engineer2, "fresh", { status: "building" }), /waits/, "another lane's feature run starts it as new work");
  await update(ENGINEER, "fresh", { status: "building" });
  await update(LANE, "fresh", { status: "blocked" });
  await tasks.update("fresh-2", { status: "done" });
  await tick(FIVE);
  assert.deepEqual([tasks.get("fresh").status, tasks.get("fresh").owner], ["decided", LANE]);
  await claim(LANE, "fresh");
  await tasks.update("fresh", { status: "done" });
  await tasks.update("fresh", { status: "decided" });
  await assert.rejects(claim(LANE, "fresh"), /waits/, "a reopened task is new work");
});

test("a status set by hand first does not get an unclaimed task past the cap", async (t) => {
  const { tick, claim, update } = setup(t);
  await tick(FIVE);
  for (const status of ["review", "blocked"]) {
    await update(LANE, "fresh", { status });
    await assert.rejects(claim(LANE, "fresh"), /waits/);
    await update(LANE, "fresh", { owner: LANE });
    await assert.rejects(claim(LANE, "fresh"), /waits/);
    await update(LANE, "fresh", { clear_owner: true });
  }
});

test("while merging is paused the PM and the operator hear once per change that only the operator can lower the count", async (t) => {
  const { sent, alerts, tick } = setup(t);
  const caps = () => sent.splice(0).filter(([, text]) => /open PR cap/.test(text)).map(([, text]) => text);
  for (const mode of ["shadow", "disabled"]) await tick(FIVE, { mode });
  await tick(FIVE);
  const [text, ...more] = caps();
  assert.equal(more.length, 0, "an unreadable policy keeps the last known mode");
  assert.match(text, /only the operator can lower the count/);
  assert.doesNotMatch(text, /close PR #N/);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /only you can lower the count/);
  await tick(FIVE, { mode: "live" });
  assert.match(caps()[0], /record "close PR #N/);
  assert.equal(alerts.length, 1);
});

test("a PM that replaces another hears that the cap holds", async (t) => {
  const { sent, tick, saveRun } = setup(t);
  await tick(FIVE);
  sent.length = 0;
  saveRun({ id: "fac0001", name: "factory", instances: { pm: [OUTSIDER], lane: [LANE] } });
  await tick(FIVE);
  assert.ok(sent.some(([address, text]) => address === OUTSIDER && /cap holds/.test(text)));
});

test("a malformed cap file or an unreadable run file refuses no session outside the factory", async (t) => {
  const { cfg, runs, tick, claim } = setup(t);
  await tick(FIVE);
  for (const [name, text] of [["broken1", "{"], ["broken2", "[]"], ["broken3", '{"status":"running","definition":{"name":"factory"},"instances":{"feature":7}}']]) writeFileSync(join(runs, `${name}.json`), text);
  await claim(OUTSIDER, "fresh");
  await assert.rejects(claim(LANE, "fresh-2"), /waits/, "the readable factory run still holds its lanes");
  for (const saved of [{}, { waiting: [{}], claimable: [] }, { waiting: [1, 2, 3, 4, 5], claimable: [] }, { waiting: FIVE }, null]) {
    writeFileSync(prCapFile(cfg), JSON.stringify(saved && { at: Date.now(), cap: 5, ...saved }));
    await claim(OUTSIDER, "fresh");
  }
});
