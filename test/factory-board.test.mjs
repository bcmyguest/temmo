// The factory tick's board reconcile (lib/factory-board.ts) against a real task store and a fake gh.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { autoAnswerTasks, closeObsoletePrs, closeRequestedPrs, closeStaleDrafts, liveSessions, openPrReport, reconcilePrTasks, releaseStaleOwners, unblockTasks } from "../lib/factory-board.ts";
import { boardSummary } from "../lib/board-summary.ts";
import { createFileBackend } from "../lib/tasks.ts";

const URL_OF = (n) => `https://github.com/o/r/pull/${n}`;
const NOW = Date.parse("2026-12-14T00:00:00Z");
const DAYS_AGO = (d) => new Date(NOW - d * 86_400_000).toISOString();
const LANE = "claude#aaaaaaaaaaaaaaaa";
const GONE = "claude#bbbbbbbbbbbbbbbb";

async function store(t, tasks) {
  const dir = mkdtempSync(path.join(tmpdir(), "temmo-board-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const backend = createFileBackend(path.join(dir, "tasks.json"));
  for (const { id, status = "open", owner, notes = [], ask, blockers = [], by = LANE } of tasks) {
    await backend.add({ id, title: id, status });
    if (owner) await backend.update(id, { owner });
    for (const blocker of blockers) await backend.update(id, { block: blocker });
    for (const text of notes) await backend.update(id, { progress: { by, text } });
    if (ask) await backend.update(id, { ask });
  }
  return backend;
}

const ghRun = (calls) => async (file, argv) => { calls.push([file, ...argv]); return { status: 0, stdout: "", stderr: "" }; };

test("a task whose newest linked PR merged by hand is done; a review task whose PR closed is decided with no owner", async (t) => {
  const tasks = await store(t, [
    { id: "merged", status: "review", owner: LANE, notes: [`PR ${URL_OF(1)}`] },
    { id: "closed", status: "review", owner: LANE, notes: [`PR ${URL_OF(2)}`] },
    { id: "superseded", status: "review", notes: [`old ${URL_OF(1)}`, `new ${URL_OF(3)}`] },
    { id: "building", status: "building", owner: LANE, notes: [`PR ${URL_OF(1)}`] },
    { id: "mention", status: "review", notes: ["see #1"] },
    { id: "landed", status: "blocked", notes: ["landed as PR #1"] },
  ]);
  const prs = [
    { number: 1, url: URL_OF(1), state: "MERGED", headRefName: "team/a" },
    { number: 2, url: URL_OF(2), state: "CLOSED", headRefName: "team/b" },
    { number: 3, url: URL_OF(3), state: "OPEN", headRefName: "team/c" },
  ];
  assert.deepEqual(await reconcilePrTasks(tasks, prs, "factory-tick"), ["done: merged (#1 merged)", "decided: closed (#2 closed unmerged)", "done: landed (#1 merged)"]);
  assert.equal(tasks.get("merged").status, "done");
  assert.equal(tasks.get("closed").status, "decided");
  assert.equal(tasks.get("closed").owner, undefined);
  assert.match(tasks.get("closed").progress.at(-1).text, /closed unmerged.*team\/b/);
  assert.equal(tasks.get("superseded").status, "review", "the newest link decides, and #3 is open");
  assert.equal(tasks.get("building").status, "building", "a lane building a follow-up keeps it");
  assert.equal(tasks.get("mention").status, "review", "a bare #N is not a link");
  assert.deepEqual(await reconcilePrTasks(tasks, prs, "factory-tick"), [], "a second pass changes nothing");
});

test("decided and blocked tasks drop an owner that is gone; a live lane's task keeps it", async (t) => {
  const tasks = await store(t, [
    { id: "stale", status: "decided", owner: GONE },
    { id: "kept", status: "decided", owner: LANE },
    { id: "built", status: "building", owner: GONE },
    { id: "parked", status: "blocked", owner: GONE },
    { id: "waiting", status: "blocked", owner: "claude#dddddddddddddddd" },
  ]);
  const roles = liveSessions([
    { status: "running", instances: { lane: [LANE], feature: ["run:child"] }, sessions: { pm: "claude#cccccccccccccccc" } },
    { status: "done", instances: { lane: [GONE] } },
  ]);
  assert.deepEqual([...roles].sort(), [LANE, "claude#cccccccccccccccc"]);
  assert.deepEqual(await releaseStaleOwners(tasks, { roles }, "factory-tick"), [`unowned: stale (was ${GONE})`], "no session list leaves blocked tasks alone");
  const sessions = new Set(["claude#dddddddddddddddd"]);
  assert.deepEqual(await releaseStaleOwners(tasks, { roles, sessions }, "factory-tick"), [`unowned: parked (was ${GONE})`]);
  assert.equal(tasks.get("stale").owner, undefined);
  assert.equal(tasks.get("parked").owner, undefined);
  assert.equal(tasks.get("kept").owner, LANE);
  assert.equal(tasks.get("waiting").owner, "claude#dddddddddddddddd", "a live session's blocked task keeps its owner");
  assert.equal(tasks.get("built").owner, GONE, "a building task is the stall check's job");
});

test("a blocked task whose blockers are all done goes back to decided, unless a question or a merge hold keeps it", async (t) => {
  const tasks = await store(t, [
    { id: "dep", status: "done" },
    { id: "open-dep", status: "decided" },
    { id: "free", status: "blocked", blockers: ["dep"] },
    { id: "still", status: "blocked", blockers: ["dep", "open-dep"] },
    { id: "asked", status: "blocked", blockers: ["dep"], ask: { text: "Which?", by: LANE } },
    { id: "held", status: "blocked", blockers: ["dep"], notes: ["merge refused: rebase needed"], by: "merge-sweep" },
    { id: "none", status: "blocked" },
  ]);
  assert.deepEqual(await unblockTasks(tasks, "factory-tick"), ["decided: free (blockers done)"]);
  assert.equal(tasks.get("free").status, "decided");
  for (const id of ["still", "asked", "held", "none"]) assert.equal(tasks.get(id).status, "blocked", id);
  assert.deepEqual(await unblockTasks(tasks, "factory-tick"), []);
});

test("an open PR whose task is done with a merged PR, or that a newer PR for the same task replaced, closes with a comment; a done task with nothing merged keeps its PR", async (t) => {
  const tasks = await store(t, [
    { id: "finished", status: "done", notes: [`PR ${URL_OF(20)}`] },
    { id: "redone", status: "review", notes: [`first ${URL_OF(21)}`, `again PR #22`] },
    { id: "active", status: "review", notes: [`PR ${URL_OF(23)}`] },
    { id: "merged-later", status: "done", notes: [`try ${URL_OF(24)}`, `landed ${URL_OF(25)}`] },
    { id: "merged-first", status: "done", notes: [`landed ${URL_OF(26)}`, `follow-up ${URL_OF(27)}`] },
  ]);
  const files = [{ path: "lib/a.ts" }];
  const prs = [20, 21, 22, 23, 24, 27].map((number) => ({ number, url: URL_OF(number), state: "OPEN", headRefName: `team/x${number}`, files }));
  prs.push({ number: 25, url: URL_OF(25), state: "MERGED", headRefName: "land/y", files }, { number: 26, url: URL_OF(26), state: "MERGED", headRefName: "land/z", files });
  const calls = [];
  const expected = ["#21: superseded by #22 for task redone", "#24: superseded by #25 for task merged-later", "#27: task merged-first is done; #26 merged"];
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: false, run: ghRun(calls) }), expected.map((line) => `would close ${line}`));
  assert.equal(calls.length, 0, "shadow writes nothing");
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: true, run: ghRun(calls) }), expected.map((line) => `closed ${line}`));
  assert.deepEqual(calls.map((call) => call[3]), ["21", "24", "27"]);
  assert.match(calls[0][5], /superseded by #22.*branch team\/x21 stays/);
});

test("the board line lists open work and says no question waits on the operator", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "temmo-board-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, XDG_DATA_HOME: dir, HOME: dir };
  const { openTasks } = await import("../lib/tasks.ts");
  const backend = openTasks("demo", env);
  await backend.add({ id: "a", title: "a", status: "decided" });
  await backend.add({ id: "b", title: "b", status: "done" });
  await backend.add({ id: "c", title: "c", status: "blocked" });
  const first = boardSummary("demo", env);
  assert.match(first.line, /decided 1 \(a\); building 0; review 0; blocked 1 \(c\); questions waiting on the operator: none\./);
  await backend.update("c", { ask: { text: "Hold?", by: "land" } });
  const asked = boardSummary("demo", env);
  assert.match(asked.line, /questions waiting on the operator: c\./);
  assert.equal(asked.fingerprint, first.fingerprint, "a question moves no task");
  await backend.update("a", { status: "building" });
  assert.notEqual(boardSummary("demo", env).fingerprint, first.fingerprint);
  assert.deepEqual(boardSummary("bad name", env), { line: "", fingerprint: "" });
});

test("a stale draft team PR closes with its branch kept and releases its task; a fresh or built one stays", async (t) => {
  const tasks = await store(t, [
    { id: "idle", status: "review", owner: GONE, notes: [`PR ${URL_OF(10)}`] },
    { id: "busy", status: "building", owner: LANE, notes: [`PR ${URL_OF(11)}`] },
  ]);
  const prs = [
    { number: 10, url: URL_OF(10), state: "OPEN", isDraft: true, headRefName: "team/runaaaaaa", updatedAt: DAYS_AGO(4) },
    { number: 11, url: URL_OF(11), state: "OPEN", isDraft: true, headRefName: "team/runbbbbbb", updatedAt: DAYS_AGO(9) },
    { number: 12, url: URL_OF(12), state: "OPEN", isDraft: true, headRefName: "team/runcccccc", updatedAt: DAYS_AGO(1) },
    { number: 13, url: URL_OF(13), state: "OPEN", isDraft: false, headRefName: "team/rundddddd", updatedAt: DAYS_AGO(9) },
    { number: 14, url: URL_OF(14), state: "OPEN", isDraft: true, headRefName: "fix/host", updatedAt: DAYS_AGO(9) },
  ];
  const calls = [];
  const args = { prs, tasks, runOf: () => undefined, cwd: "/repo", days: 3, by: "factory-tick", now: NOW, run: ghRun(calls) };
  assert.deepEqual(await closeStaleDrafts({ ...args, live: false }), ["would close draft #10 (4 days idle), release idle"]);
  assert.equal(calls.length, 0, "shadow writes nothing");
  assert.deepEqual(await closeStaleDrafts({ ...args, live: true }), ["closed draft #10 (4 days idle), released idle"]);
  assert.deepEqual(calls.map((call) => call.slice(0, 4)), [["gh", "pr", "close", "10"]]);
  assert.match(calls[0][5], /branch team\/runaaaaaa stays; task idle is back to decided/);
  assert.equal(tasks.get("idle").status, "decided");
  assert.equal(tasks.get("idle").owner, undefined);
  assert.equal(tasks.get("busy").status, "building");
});

test("auto all answers a merge ask with its first option; auto risky leaves it and answers a plain agent ask", async (t) => {
  const tasks = await store(t, [
    { id: "merge", status: "blocked", ask: { text: "Merge #5 (abc)? It touches the runner.", by: "merge-sweep", options: ["Merge", "Hold"] } },
    { id: "agent", status: "decided", ask: { text: "Which layout?", by: LANE, options: ["Grid", "List"] } },
    { id: "old", status: "done", ask: { text: "Merge #4?", by: "merge-sweep", options: ["Merge", "Hold"] } },
  ]);
  assert.deepEqual(await autoAnswerTasks(tasks, { mode: "on", ts: 1 }, "auto-mode"), [], "outside auto mode nothing is answered");
  assert.deepEqual((await autoAnswerTasks(tasks, { mode: "auto", scope: "risky", ts: 1 }, "auto-mode")).map((item) => [item.id, item.answer]), [["agent", "Grid"]]);
  assert.deepEqual((await autoAnswerTasks(tasks, { mode: "auto", scope: "all", ts: 1 }, "auto-mode")).map((item) => [item.id, item.answer]), [["merge", "Merge"]]);
  assert.equal(tasks.get("merge").question.answer.text, "Merge");
  assert.equal(tasks.get("old").question.answer, undefined, "a done task's question is left alone");
});

test("the PM's brief says whether the board moved since its last brief; an idle round counts toward no cadence", async (t) => {
  const { writeFileSync, readFileSync, mkdirSync: mkdir } = await import("node:fs");
  const { boardLines } = await import("../lib/pattern-runs.ts");
  const { ACTIVE_ROUND, IDLE_ROUND } = await import("../lib/board-summary.ts");
  const { openTasks } = await import("../lib/tasks.ts");
  const home = mkdtempSync(path.join(tmpdir(), "temmo-board-pm-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, "data") };
  const cfg = { project: "demo", peer: "claude", session: "0123456789abcdef", stateDir: path.join(home, "state"), enabled: true, peers: [] };
  const dir = path.join(cfg.stateDir, "runner", "pattern-runs", "demo");
  mkdir(dir, { recursive: true });
  const run = { id: "mxkqppu2448cb1", pattern: "factory", status: "running", definition: { name: "factory", roles: [], handoffs: [] } };
  writeFileSync(path.join(dir, `${run.id}.json`), `${JSON.stringify(run)}\n`);
  const backend = openTasks("demo", env);
  await backend.add({ id: "a", title: "a", status: "decided" });
  const first = await boardLines(cfg, run, { id: "pm" }, env);
  assert.match(first, /^\nBoard now, .*decided 1 \(a\)/);
  assert.ok(!first.includes(IDLE_ROUND) && !first.includes(ACTIVE_ROUND), "the first brief has nothing to compare");
  assert.ok((await boardLines(cfg, run, { id: "pm" }, env)).endsWith(IDLE_ROUND));
  assert.equal(JSON.parse(readFileSync(path.join(dir, `${run.id}.json`), "utf8")).boardSeen, run.boardSeen, "the run file keeps the fingerprint");
  await backend.update("a", { status: "building" });
  const lane = await boardLines(cfg, run, { id: "lane" }, env);
  assert.ok(lane.includes("building 1 (a)") && !lane.includes("round"), "a lane gets the board, not the round");
  assert.ok((await boardLines(cfg, run, { id: "pm" }, env)).endsWith(ACTIVE_ROUND), "the lane's brief does not consume the PM's comparison");
  assert.equal(await boardLines(cfg, { ...run, pattern: "feature" }, { id: "pm" }, env), "");
});

test("the factory PM counts only active rounds toward the scout and direction cadence", async () => {
  const { BUILT_IN_PATTERNS } = await import("../lib/catalog/patterns.ts");
  const pm = BUILT_IN_PATTERNS.factory.roles.find((role) => role.id === "pm");
  assert.match(pm.responsibility ?? pm.prompt, /3\+ active rounds since course set and none newer: scout due\. 7 3\+ active rounds since course set: direction due\./);
});

// #446 stayed open beside #468: the sweep's "bounced #446" note named it with a bare #N the reconcile did not read.
test("the merge sweep's bounced and review-requested notes link their PR, so a newer PR for the task closes the older one", async (t) => {
  const tasks = await store(t, [{ id: "redone", status: "decided", notes: ["bounced #30 at abc: failing checks", "review requested #31 at def: request review"], by: "merge-sweep" }]);
  const prs = [30, 31].map((number) => ({ number, url: URL_OF(number), state: "OPEN", headRefName: `team/x${number}`, files: [{ path: "lib/a.ts" }] }));
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: false, run: ghRun([]) }), ["would close #30: superseded by #31 for task redone"]);
});

test("a PM note 'close PR #N: why' closes that open team PR with the reason; other branches, closed PRs and repeat ticks are left alone", async (t) => {
  const PM = "claude#cccccccccccccccc";
  const tasks = await store(t, [{ id: "dup", status: "review", notes: ["PR #41 keeps the work", "close PR #40: duplicate of PR #41", "close PR #42: not a team branch", "close PR #43: already closed"], by: PM }]);
  const prs = [
    { number: 40, url: URL_OF(40), state: "OPEN", headRefName: "team/x40" },
    { number: 41, url: URL_OF(41), state: "OPEN", headRefName: "team/x41" },
    { number: 42, url: URL_OF(42), state: "OPEN", headRefName: "fix/y" },
    { number: 43, url: URL_OF(43), state: "CLOSED", headRefName: "team/x43" },
  ];
  const calls = [];
  assert.deepEqual(await closeRequestedPrs({ prs, tasks, cwd: "/repo", live: false, run: ghRun(calls) }), [`would close #40: ${PM} on task dup: duplicate of PR #41`]);
  assert.ok(!calls.some((call) => call[1] === "pr"), "shadow mode only reads");
  assert.deepEqual(await closeRequestedPrs({ prs, tasks, cwd: "/repo", live: true, run: ghRun(calls) }), [`closed #40: ${PM} on task dup: duplicate of PR #41`]);
  const closes = calls.filter((call) => call[1] === "pr");
  assert.deepEqual(closes.map((call) => call.slice(1, 4)), [["pr", "close", "40"]]);
  assert.match(closes[0][5], /duplicate of PR #41/);
  // A close request is not a link: the task's newest linked PR stays #41, so the closed #40 does not send it back to decided.
  assert.deepEqual(await reconcilePrTasks(tasks, prs.map((pr) => pr.number === 40 ? { ...pr, state: "CLOSED" } : pr), "factory-tick"), []);
});

test("the PM report lists open team PRs no task names and tasks with several open PRs; nothing to report is empty", async (t) => {
  const tasks = await store(t, [{ id: "two", status: "review", notes: ["PR #50", "PR #51"] }, { id: "one", status: "review", notes: ["PR #52"] }]);
  const open = (number) => ({ number, url: URL_OF(number), state: "OPEN", headRefName: `team/x${number}`, title: `t${number}` });
  const report = openPrReport(tasks, [open(50), open(51), open(52), open(53), { ...open(54), headRefName: "fix/z" }]);
  assert.match(report, /task two has 2 open PRs \(#50 is covered by #51\)/);
  assert.match(report, /#53 \(team\/x53, t53\) names no task/);
  assert.doesNotMatch(report, /#52|#54/);
  assert.equal(openPrReport(tasks, [open(52)]), "");
});

// #435 (ADR 0007 docs) closed as superseded by #442 (sqlite test pins): both named one task, but #442 lacked #435's files.
test("a newer PR for the task that lacks some of the older PR's files does not supersede it", async (t) => {
  const tasks = await store(t, [{ id: "dbos", status: "review", notes: ["PR #35", "PR #36", "PR #37"] }]);
  const pr = (number, paths) => ({ number, url: URL_OF(number), state: "OPEN", headRefName: `team/x${number}`, files: paths.map((path) => ({ path })) });
  const prs = [pr(35, ["docs/adr/0007.md", "test/parity.test.mjs"]), pr(36, ["test/runner.test.mjs"]), pr(37, ["docs/adr/0007.md", "test/parity.test.mjs", "README.md"])];
  assert.deepEqual(await closeObsoletePrs({ prs, tasks, cwd: "/repo", live: false, run: ghRun([]) }), ["would close #35: superseded by #37 for task dbos"]);
  assert.deepEqual(await closeObsoletePrs({ prs: prs.slice(0, 2), tasks, cwd: "/repo", live: false, run: ghRun([]) }), []);
});

// #462 closed on a PM note although #463 lacked two of its files; the report now names them.
test("the PM report names the files an older PR changes that the task's newest PR lacks", async (t) => {
  const tasks = await store(t, [{ id: "two", status: "review", notes: ["PR #62", "PR #63"] }]);
  const pr = (number, paths) => ({ number, url: URL_OF(number), state: "OPEN", headRefName: `team/x${number}`, files: paths.map((path) => ({ path })) });
  const report = openPrReport(tasks, [pr(62, ["lib/receipts.ts", "lib/chat.ts", "test/seen.test.mjs"]), pr(63, ["lib/chat.ts"])]);
  assert.match(report, /task two has 2 open PRs \(#62 changes 2 file\(s\) #63 lacks: lib\/receipts.ts, test\/seen.test.mjs\)/);
});

// A note "close PR #N" stayed on the task, so the tick closed the PR again on every tick after anyone reopened it.
test("a close request acts once: a PR reopened after it, or already closed this tick, is left alone", async (t) => {
  const tasks = await store(t, [{ id: "dup", status: "review", notes: ["close PR #70: duplicate", "close PR #71: duplicate"] }]);
  const at = tasks.list()[0].progress[0].at;
  const prs = [70, 71].map((number) => ({ number, url: URL_OF(number), state: "OPEN", headRefName: `team/x${number}` }));
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (argv[0] === "api" && argv[1].endsWith("/70/events")) return { status: 0, stdout: `${new Date(at - 60_000).toISOString()}\n${new Date(at + 60_000).toISOString()}\n`, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.deepEqual(await closeRequestedPrs({ prs, tasks, cwd: "/repo", live: true, run }), ["closed #71: claude#aaaaaaaaaaaaaaaa on task dup: duplicate"]);
  calls.length = 0;
  assert.deepEqual(await closeRequestedPrs({ prs, tasks, cwd: "/repo", live: true, run, skip: new Set([71]) }), []);
  assert.ok(!calls.some((call) => call[2] === "close"));
  const failing = async () => ({ status: 1, stdout: "", stderr: "HTTP 502" });
  assert.deepEqual(await closeRequestedPrs({ prs: prs.slice(1), tasks, cwd: "/repo", live: true, run: failing }), [], "an unknown reopen history closes nothing");
});

// #421 closed as "superseded by #445" though #445 was another task and lacked 7 of #421's files.
test("a close request naming a replacement that lacks the PR's files keeps it open once, notes why, and closes when covered", async (t) => {
  const PM = "claude#cccccccccccccccc";
  const tasks = await store(t, [{ id: "stack", status: "review", notes: ["close PR #50: superseded by #51, the extra files were base drift", "close PR #52: superseded by #53"], by: PM }]);
  const prs = [
    { number: 50, url: URL_OF(50), state: "OPEN", headRefName: "team/x50", files: [{ path: "lib/a.ts" }, { path: "test/b.test.mjs" }] },
    { number: 51, url: URL_OF(51), state: "OPEN", headRefName: "team/x51", files: [{ path: "lib/a.ts" }] },
    { number: 52, url: URL_OF(52), state: "OPEN", headRefName: "team/x52", files: [{ path: "lib/c.ts" }] },
    { number: 53, url: URL_OF(53), state: "OPEN", headRefName: "team/x53", files: [{ path: "lib/c.ts" }, { path: "lib/d.ts" }] },
  ];
  const calls = [];
  const out = await closeRequestedPrs({ prs, tasks, cwd: "/repo", live: true, run: ghRun(calls) });
  assert.deepEqual(out, ["kept #50 open: #51 lacks test/b.test.mjs", `closed #52: ${PM} on task stack: superseded by #53`]);
  assert.deepEqual(calls.filter((call) => call[1] === "pr").map((call) => call[3]), ["52"]);
  const note = tasks.list()[0].progress.at(-1).text;
  assert.match(note, /^kept #50 open: #51 lacks test\/b\.test\.mjs/);
  assert.doesNotMatch(note, /close PR #50/, "the note is not itself a close request");
  assert.doesNotMatch(note, /PR #50/, "the note does not link #50 to this task");
  assert.deepEqual(await closeRequestedPrs({ prs: prs.slice(0, 2), tasks, cwd: "/repo", live: true, run: ghRun([]) }), [], "the refusal is logged once");
});
