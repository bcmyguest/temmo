// The factory stall watchdog: wake an idle owner once, then tell the PM once per stall episode.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkStalls, stallFile } from "../lib/factory-stall.ts";
import { factoryTick, stallMinutes } from "../lib/factory-tick.ts";
import { tickFn } from "../runner/schedules.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const MIN = 60_000;
const T = 45 * MIN;
const NOW = 1_000 * T;

function store(list) {
  const updates = [];
  return {
    updates,
    list: () => list,
    update: async (id, patch) => { updates.push([id, patch]); list.find((task) => task.id === id).progress.push({ at: NOW, ...patch.progress }); return {}; },
  };
}

function setup(t) {
  return { project: "demo", stateDir: join(tempDir(t, "temmo-factory-stall-"), "state") };
}

const task = (id, owner, progressAt, status = "building") => ({ id, title: `Task ${id}`, status, owner, created: 0, progress: [{ at: progressAt, by: owner, text: "working" }] });
const idle = (address, lastTurnAt) => ({ address, status: "idle", run: null, lastTurnAt, updatedAt: NOW });

async function tick(cfg, tasks, owned, now = NOW) {
  const sent = [];
  const lines = await checkStalls({ cfg, tasks, owned, pms: ["claude#pm"], notify: async (address, text) => { sent.push([address, text]); }, thresholdMs: T, now });
  return { sent, lines };
}

test("a stalled building task wakes its idle owner and records a progress line", async (t) => {
  const cfg = setup(t);
  const tasks = store([task("a", "claude#own1", NOW - 60 * MIN)]);
  const { sent, lines } = await tick(cfg, tasks, [idle("claude#own1", NOW - 50 * MIN)]);
  assert.deepEqual(lines, ["stall: woke claude#own1 for a after 50 min idle"]);
  assert.deepEqual(sent.map(([address]) => address), ["claude#own1"]);
  assert.match(sent[0][1], /Task a \("Task a"\) is building under you.*50 min/);
  assert.deepEqual(tasks.updates, [["a", { progress: { by: "factory-stall", text: "stall: woke claude#own1 after 50 min idle" } }]]);
});

test("an owner in a turn, or with a queued run, is left alone", async (t) => {
  const cfg = setup(t);
  const tasks = store([task("a", "claude#run", 0), task("b", "claude#queued", 0, "review")]);
  const owned = [{ address: "claude#run", status: "running", run: { id: "r" }, lastTurnAt: 0 }, { ...idle("claude#queued", 0), run: { id: "q" } }];
  assert.deepEqual(await tick(cfg, tasks, owned), { sent: [], lines: [] });
  assert.deepEqual(tasks.updates, []);
});

test("recent progress or a recent owner turn is not a stall", async (t) => {
  const cfg = setup(t);
  const tasks = store([task("a", "claude#own1", NOW - 10 * MIN), task("b", "claude#own2", NOW - 60 * MIN, "review")]);
  assert.deepEqual(await tick(cfg, tasks, [idle("claude#own1", NOW - 60 * MIN), idle("claude#own2", NOW - 5 * MIN)]), { sent: [], lines: [] });
});

test("a woken owner still idle a threshold later escalates to the PM once", async (t) => {
  const cfg = setup(t);
  const tasks = store([task("a", "claude#own1", NOW - 60 * MIN)]);
  await tick(cfg, tasks, [idle("claude#own1", NOW - 60 * MIN)]);
  // The woken turn ended at once and posted nothing; 30 minutes on is not yet a second threshold.
  assert.deepEqual((await tick(cfg, tasks, [idle("claude#own1", NOW + MIN)], NOW + 30 * MIN)).lines, []);
  const later = await tick(cfg, tasks, [idle("claude#own1", NOW + MIN)], NOW + 50 * MIN);
  assert.deepEqual(later.lines, ["stall: told PM claude#pm about a"]);
  assert.match(later.sent[0][1], /a \(building, claude#own1 was woken and stayed idle, 110 min without progress\)/);
  assert.deepEqual((await tick(cfg, tasks, [idle("claude#own1", NOW + MIN)], NOW + 200 * MIN)).sent, []);
  assert.equal(tasks.updates.length, 1);
});

test("a gone or closed owner goes straight to the PM with every stalled task in one message", async (t) => {
  const cfg = setup(t);
  const tasks = store([task("a", "claude#gone", NOW - 60 * MIN), task("b", "claude#ended", NOW - 90 * MIN, "review"), task("c", "claude#down", NOW - 60 * MIN)]);
  const owned = [{ ...idle("claude#ended", NOW), status: "ended" }, { ...idle("claude#down", 0), down: { reason: "sandbox deleted", at: 0 } }];
  const { sent, lines } = await tick(cfg, tasks, owned);
  assert.deepEqual(lines, ["stall: told PM claude#pm about a, b, c"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /a \(building, claude#gone is gone, 60 min without progress\); b \(review, claude#ended is gone, 90 min/);
  assert.deepEqual(tasks.updates, []);
});

test("no repeat within an episode, and new progress starts a new one", async (t) => {
  const cfg = setup(t);
  const list = [task("a", "claude#own1", NOW - 60 * MIN), task("b", "claude#gone", NOW - 60 * MIN)];
  const tasks = store(list);
  const owned = [idle("claude#own1", NOW - 60 * MIN)];
  assert.equal((await tick(cfg, tasks, owned)).sent.length, 2);
  for (const at of [NOW + 5 * MIN, NOW + 10 * MIN, NOW + 20 * MIN]) assert.deepEqual((await tick(cfg, tasks, owned, at)).sent, []);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(stallFile(cfg), "utf8"))).sort(), ["a", "b"]);
  // New progress on a ends its episode: the next stall wakes the owner again.
  list[0].progress.push({ at: NOW + 20 * MIN, by: "claude#own1", text: "still on it" });
  assert.deepEqual((await tick(cfg, tasks, owned, NOW + 70 * MIN)).lines, ["stall: woke claude#own1 for a after 50 min idle"]);
});

test("factory.json stallMinutes sets the threshold", (t) => {
  const root = tempDir(t, "temmo-factory-stall-root-");
  assert.equal(stallMinutes(root), 45);
  mkdirSync(join(root, ".temmo", "factory"), { recursive: true });
  writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ stallMinutes: 90 }));
  assert.equal(stallMinutes(root), 90);
  writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ stallMinutes: "soon" }));
  assert.throws(() => stallMinutes(root), /stallMinutes must be a positive number/);
});

test("a tick line with the journal prefix reaches the runner journal", async () => {
  const lines = [];
  const cwd = tempDir(fileEnd, "temmo-factory-stall-journal-");
  const script = "console.log('sweep: quiet'); console.log('journal: stall: woke claude#a for t1 after 50 min idle')";
  await tickFn({ name: "product-team", cwd, command: [process.execPath, "-e", script], timeoutMs: 5000 }, { env: { TEMMO_SCOPE: "off", PATH: process.env.PATH }, log: (line) => lines.push(line), projects: [] })(new Date(0), new Date(0), { step: (_name, run) => run() });
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "product-team: stall: woke claude#a for t1 after 50 min idle");
  assert.match(lines[1], /^product-team: ok in \d+ ms$/);
});

test("the factory tick runs the check and prefixes its lines for the journal", async (t) => {
  const home = tempDir(t, "temmo-factory-stall-tick-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ factory: true }));
  const root = join(home, "repo");
  mkdirSync(root);
  writeFileSync(join(root, "MISSION.md"), "# Mission\n");
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const policy = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
  const run = async (file, argv) => ({ status: 0, stdout: file === "git" && argv[0] === "show" ? policy : file === "gh" && argv[1] === "list" ? "[]" : "", stderr: "" });
  const runner = { startPattern: async () => ({ status: 201, body: { id: "fac0001", status: "running" } }), get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  const tasks = store([task("a", "claude#gone", Date.now() - 60 * MIN)]);
  const lines = await factoryTick({ cfg, root, runner, env, run, tasks });
  assert.deepEqual(lines, ["journal: stall: no factory PM to tell about a", "started: run fac0001"]);
});

test("an owner whose process exited mid-build is rebriefed back up at once and told to continue, once per episode", async (t) => {
  const cfg = setup(t);
  const tasks = store([task("a", "claude#crashed", NOW - 2 * MIN)]);
  const owned = [{ ...idle("claude#crashed", NOW - 2 * MIN), down: { reason: "the claude process exited", at: NOW - MIN } }];
  const sent = [];
  const rebriefed = [];
  const run = () => checkStalls({ cfg, tasks, owned, pms: ["claude#pm"], thresholdMs: T, now: NOW,
    notify: async (address, text) => { sent.push([address, text]); },
    rebrief: async (address) => { rebriefed.push(address); return `rebriefed ${address}`; } });
  assert.deepEqual(await run(), ["stall: rebriefed claude#crashed", "stall: revived claude#crashed for a"]);
  assert.deepEqual(rebriefed, ["claude#crashed"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /process exited while task a .* Continue it/);
  assert.equal(tasks.updates[0][1].progress.text, "stall: revived claude#crashed after its process exited");
  assert.deepEqual(await run(), []);
  assert.equal(rebriefed.length, 1);
});
