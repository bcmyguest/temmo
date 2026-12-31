// A task's `now` in the store: work and the agent's line are two parts that never erase each other, a killed writer clears, and the
// same write twice writes once. docs/tasks.md#now
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { taskStep } from "../lib/factory-step.ts";
import { updateTask } from "../lib/surfaces/task-view.ts";
import { bookFor, LINE_MAX, lineText, processPlace, readNow, trackWork, WORK_LIMIT_MS } from "../lib/task-now.ts";
import { lineOfTurn, recordTurnLine } from "../lib/task-turn.ts";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OWNER = "claude#0123456789abcdef";
const OTHER = "claude#fedcba9876543210";
const HEAD = "a".repeat(40);
const HOUR = 3_600_000;
const cfgOf = (address, stateDir) => ({ project: "demo", peer: address.split("#")[0], session: address.split("#")[1], stateDir });

function setup(t) {
  const home = tempDir(t, "task-now-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const file = taskStoreFile("demo", env);
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "t", title: "T", status: "decided" }, 1);
  writeStore(file, doc);
  const backend = createFileBackend(file);
  const update = (args, by = OWNER) => updateTask(cfgOf(by, join(home, "state")), { id: "t", ...args }, env);
  return { env, file, backend, update, stateDir: join(home, "state"), get: () => backend.get("t"), claim: () => update({ owner: OWNER, status: "building" }) };
}
const factory = (over = {}) => ({ sweeping: true, reviewing: false, reviewers: new Set(), ...over });
const stamp = file => { const { ino, mtimeMs } = statSync(file); return `${ino} ${mtimeMs}`; };

test("a claim says the build started, without a note in the history", async t => {
  const { claim, get } = setup(t);
  await claim();
  assert.deepEqual([get().now.work.step, get().now.work.text, get().now.work.by], ["build", "build started", OWNER]);
  assert.deepEqual(get().progress, []);
});

test("the agent's line stays while a verify runs, and its result leaves the line alone", async t => {
  const { claim, get, update, backend } = setup(t);
  await claim();
  await update({ now: "writing the change" });
  let seen;
  await trackWork({ tasks: backend, id: "t", by: "land" }, { step: "check", text: "verifying #7", head: HEAD }, async () => {
    await update({ now: "running the tests" });
    seen = get();
    return "ok";
  }, () => ({ text: "verify passed for #7" }));
  assert.deepEqual([seen.now.work.text, seen.now.work.pid, seen.now.line.text], ["verifying #7", process.pid, "running the tests"]);
  const at = taskStep(seen, undefined, factory());
  assert.deepEqual([at.step, at.doing, at.live], ["check", "verifying #7", true], "running work shows before the line");
  assert.deepEqual([get().now.work.text, get().now.work.until, get().now.line.text], ["verify passed for #7", undefined, "running the tests"]);
  assert.equal(get().progress.length, 0);
});

test("the same line twice writes the store once", async t => {
  const { claim, file, update, get } = setup(t);
  await claim();
  await update({ now: "running the tests" });
  const [before, text] = [stamp(file), readFileSync(file, "utf8")];
  await update({ now: " running  the tests\n" });
  assert.equal(stamp(file), before);
  assert.equal(readFileSync(file, "utf8"), text);
  await update({ now: "fixing lint" });
  assert.equal(get().now.line.text, "fixing lint");
});

test("a verify or merge whose process was killed stops showing at once", async t => {
  for (const [step, words] of [["check", "verifying #7"], ["land", "merging #7"]]) {
    const { claim, file, get } = setup(t);
    await claim();
    const script = `import { createFileBackend } from ${JSON.stringify(new URL("../lib/tasks.ts", import.meta.url).href)};
import { trackWork } from ${JSON.stringify(new URL("../lib/task-now.ts", import.meta.url).href)};
await trackWork({ tasks: createFileBackend(${JSON.stringify(file)}), id: "t", by: "land" }, { step: ${JSON.stringify(step)}, text: ${JSON.stringify(words)} }, () => new Promise(() => { console.log("running"); setInterval(() => {}, 1000); }), () => null);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    await new Promise(resolve => child.stdout.once("data", resolve));
    assert.deepEqual([taskStep(get(), undefined, factory()).step, taskStep(get(), undefined, factory()).doing], [step, words]);
    const gone = new Promise(resolve => child.once("exit", resolve));
    child.kill("SIGKILL");
    await gone;
    assert.equal(get().now.work.text, words, "nobody cleared the entry");
    assert.deepEqual(taskStep(get(), undefined, factory()), { step: "build" });
  }
});

test("a reused pid does not keep work alive; another host's work ends at its limit alone", () => {
  const now = Date.now();
  const work = { by: "land", step: "check", text: "verifying #7", at: now, pid: process.pid, where: processPlace(), until: now + WORK_LIMIT_MS };
  const live = (over, at = now) => Boolean(readNow({ status: "building", now: { work: { ...work, ...over } } }, at).live);
  assert.equal(live({}), true);
  assert.equal(live({ start: 1 }), false, "this pid now belongs to a process that started later");
  assert.equal(live({ pid: 2 ** 22 + 1, where: "another-host pid:[1]" }), true, "a pid from elsewhere means nothing here");
  assert.equal(live({ pid: 2 ** 22 + 1 }), false);
  assert.equal(live({ where: "another-host pid:[1]" }, work.until), false);
});

test("a thrown error clears the entry, and a store that cannot be written never fails the work", async t => {
  const { claim, backend, get } = setup(t);
  await claim();
  await assert.rejects(trackWork({ tasks: backend, id: "t", by: "land" }, { step: "check", text: "verifying" }, async () => { throw new Error("boom"); }, () => null), /boom/);
  assert.equal(get().now?.work, undefined);
  const broken = { now: async () => { throw new Error("disk full"); } };
  assert.equal(await trackWork({ tasks: broken, id: "t", by: "land" }, { step: "check", text: "verifying" }, async () => 5, () => ({ text: "x" })), 5);
});

test("a line is one plain line of at most 80 characters", async t => {
  assert.equal(lineText("a\u0000b\u001b[31m\nc\u202e d\u2028e"), "a b [31m c d e");
  assert.deepEqual([[...lineText("x".repeat(200))].length, lineText("x".repeat(200)).at(-1), lineText("x".repeat(LINE_MAX))], [LINE_MAX, "…", "x".repeat(LINE_MAX)]);
  const { claim, update, get } = setup(t);
  await claim();
  await assert.rejects(update({ now: "\u0007 \n" }), /one line of text/);
  assert.equal(get().now.line, undefined);
});

test("only the owner, a reviewer or the operator writes the line; a refused one writes nothing", async t => {
  const { claim, update, get } = setup(t);
  await claim();
  await assert.rejects(update({ now: "mine now", progress: "note" }, OTHER), /only the owner of t/);
  assert.deepEqual([get().now.line, get().progress], [undefined, []]);
  await update({ now: "looking at it" }, "operator#0123456789abcdef");
  assert.equal(get().now.line.text, "looking at it");
});

test("a line is dropped when its writer leaves the task, its session ends, or the task stops", async t => {
  const now = Date.now();
  const task = { id: "t", status: "building", owner: OWNER, progress: [], now: { line: { by: OWNER, text: "running the tests", at: now - HOUR } } };
  const shown = (over, writer = () => "here") => taskStep({ ...task, ...over }, undefined, factory({ writer }));
  assert.deepEqual(shown({}), { step: "build", doing: "running the tests", doingAt: now - HOUR });
  assert.deepEqual(shown({}, () => "unknown"), { step: "build", doing: "running the tests", doingAt: now - HOUR, aged: true });
  for (const [over, writer] of [[{}, () => "gone"], [{ owner: OTHER }], [{ status: "blocked" }], [{ status: "decided" }], [{ progress: [{ by: OWNER, at: now, text: "done with that" }] }]]) assert.equal(shown(over, writer).doing, undefined);
  const { claim, update, get } = setup(t);
  await claim();
  await update({ now: "running the tests" });
  await update({ status: "blocked" });
  assert.equal(get().now?.line, undefined, "the store drops it too");
  await update({ status: "building" });
  await update({ now: "again" });
  await update({ status: "done" });
  assert.equal(get().now, undefined, "a done task keeps no now");
});

test("a failure on an old head goes with the next push, and a fresh PR list wins", () => {
  const now = Date.now();
  const task = { id: "t", status: "building", owner: OWNER, progress: [], now: { work: { by: "land", step: "check", text: "verify of #7", failure: "verify failed: lint", head: HEAD, at: now - HOUR } } };
  const failure = pr => taskStep(task, pr, factory()).failure;
  assert.equal(failure(), "verify failed: lint");
  assert.equal(failure({ headSha: HEAD, checks: "pending", approved: false, at: now }), "verify failed: lint");
  assert.equal(failure({ headSha: "b".repeat(40), checks: "pending", approved: false, at: now }), undefined, "a new push");
  assert.equal(failure({ headSha: HEAD, checks: "success", approved: false, at: now }), undefined, "the list says it passed since");
  assert.equal(failure({ headSha: "b".repeat(40), checks: "pending", approved: false, at: now - 2 * HOUR }), "verify failed: lint", "a list from before the failure knows nothing of it");
  assert.equal(taskStep(task, undefined, factory({ listed: { at: now, open: new Set([9]) } })).failure, undefined, "#7 is closed");
});

test("a turn that wrote nothing gets a line from what it did; one that spoke, or did nothing, is left alone", async t => {
  assert.equal(lineOfTurn({ changes: ["Edited a.ts", "Committed: fix a", "Edited b.ts"], verification: ["npm test: 3 pass"] }), "Committed: fix a");
  assert.equal(lineOfTurn({ changes: ["Edited a.ts"], verification: ["npm test: 3 pass"] }), "npm test: 3 pass");
  assert.equal(lineOfTurn({ changes: ["Edited a.ts", "Wrote b.ts"], verification: [] }), "Wrote b.ts and 1 more");
  const { claim, env, update, get } = setup(t);
  const end = (since, lines) => recordTurnLine({ project: "demo" }, OWNER, since, { changes: [], verification: [], ...lines }, env);
  await claim();
  await end(0, {});
  assert.equal(get().now.line, undefined, "nothing to derive it from");
  await end(0, { changes: ["Edited a.ts"] });
  assert.equal(get().now.line.text, "Edited a.ts");
  await update({ now: "running the tests" });
  await end(get().now.line.at, { changes: ["Edited b.ts"] });
  assert.equal(get().now.line.text, "running the tests");
  await end(get().now.line.at + 1, { changes: ["Edited b.ts"] });
  assert.equal(get().now.line.text, "Edited b.ts", "the next turn said nothing");
  await update({ create: true, id: "u", title: "U", status: "building", owner: OWNER });
  await end(Date.now() + HOUR, { changes: ["Edited c.ts"] });
  assert.equal(get().now.line.text, "Edited b.ts", "two tasks: which one is not known");
});

test("work goes to the one task it can belong to, else to none", async t => {
  const { claim, backend, update } = setup(t);
  assert.equal(bookFor(backend, { owner: OWNER }, "x"), undefined);
  await claim();
  assert.equal(bookFor(backend, { owner: OWNER }, "x").id, "t");
  await update({ create: true, id: "u", title: "U", status: "building", owner: OWNER });
  assert.equal(bookFor(backend, { owner: OWNER }, "x"), undefined);
});

test("a store without now, and one with parts this version does not know, both read", () => {
  const task = { id: "t", status: "building", owner: OWNER, progress: [] };
  for (const now of [undefined, null, "text", 5, {}, { work: null, line: 3 }, { work: { step: "paint", text: "x", at: 1, by: "y" } }, { later: true }]) {
    assert.deepEqual(taskStep({ ...task, now }, undefined, factory()), { step: "build" });
  }
});
