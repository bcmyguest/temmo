// Closed and merged PRs on the Factory page: a closed PR's failure is not shown, and a merged PR counts as landed with or without a task.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factoryHome } from "../lib/factory-home.ts";
import { listMerged } from "../lib/pr-flow.ts";
import { createFactoryMerges, MERGES_FRESH_MS, MERGES_KEPT_MS } from "../web/server/factory-merges.ts";
import { createFactorySteps } from "../web/server/factory-steps.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Local noon, so "today" has 12 hours behind it.
const NOW = new Date(2026, 11, 30, 12).getTime();
const HOUR = 3_600_000;
const HEAD = "a".repeat(40);
const BOUNCE = `bounced #346 at ${HEAD}: failing checks: recorded-verify`;
const bounced = (over = {}) => ({ id: "t", title: "T", status: "building", progress: [{ at: NOW - 240 * HOUR, by: "merge-sweep", text: BOUNCE }], ...over });
const open = (...numbers) => ({ repos: [{ project: "p" }], prs: numbers.map(number => ({ project: "p", number, url: `https://github.com/o/r/pull/${number}`, branch: `b${number}`, headSha: HEAD, checks: "failure", approved: false, task: null })) });
const settle = () => new Promise(resolve => setImmediate(resolve));

function reader(t, list = async () => { throw new Error("no GitHub in this test"); }) {
  const cfg = { project: "p", stateDir: tempDir(t, "settled-prs-") };
  const steps = createFactorySteps({ sweeping: () => true, list });
  return { steps, read: (task, now = NOW) => { const got = steps.read(cfg, [task], now); return { ...got.steps.get("t"), refreshing: got.refreshing }; } };
}

test("a bounce or a refused merge of a PR that is no longer open is not shown", t => {
  const { steps, read } = reader(t);
  steps.remember(open(700), NOW);
  assert.equal(read(bounced()).failure, undefined);
  const refused = bounced({ status: "blocked", progress: [{ at: 1, by: "merge-sweep", text: `merge refused #346 at ${HEAD}: conflict; rebase onto main and push` }] });
  assert.equal(read(refused).failure, undefined);
});

test("the failure stays, with its time, while the PR is open or its state is unknown", t => {
  const { steps, read } = reader(t);
  assert.deepEqual([read(bounced()).failure, read(bounced()).failedAt], ["checks failed: recorded-verify", NOW - 240 * HOUR], "no list yet");
  steps.remember(open(346), NOW);
  assert.match(read(bounced()).failure, /recorded-verify|checks failed/, "still open");
  steps.remember(open(700), NOW + 1);
  const later = bounced({ progress: [{ at: NOW + 2, by: "merge-sweep", text: BOUNCE }] });
  assert.equal(read(later, NOW + 3).failure, "checks failed: recorded-verify", "the list is older than the note");
  steps.remember(open(...Array.from({ length: 50 }, (_, i) => 700 + i)), NOW + 4);
  assert.equal(read(bounced(), NOW + 5).failure, "checks failed: recorded-verify", "a full list may leave the PR out");
});

test("a blocked task's failure asks for one list and is settled by it", async t => {
  let calls = 0;
  const { read } = reader(t, async () => { calls++; return open(700); });
  const task = bounced({ status: "blocked" });
  assert.equal(read(task).refreshing, true);
  await settle();
  for (let minute = 0; minute < 20; minute++) assert.deepEqual([read(task, NOW + minute * 60_000).failure, calls], [undefined, 1]);
});

test("merged PRs count as landed, each once, beside the tasks that name them", () => {
  const tasks = [
    { id: "x", title: "Task X", status: "done", progress: [{ at: NOW - HOUR, by: "merge-sweep", text: `merged #658 at ${HEAD}` }] },
    { id: "y", title: "Task Y", status: "done", progress: [{ at: NOW - 30 * HOUR, by: "factory-tick", text: "reconciled: https://github.com/o/r/pull/659 merged" }] },
  ];
  const prs = [[658, HOUR], [659, 30 * HOUR], [660, 2 * HOUR], [661, 40 * HOUR], [500, 200 * HOUR]].map(([number, age]) => ({ number, title: `PR ${number}`, at: NOW - age }));
  const home = factoryHome({ tasks, now: NOW, prs });
  assert.deepEqual(home.landedToday.map(item => item.title), ["Task X", "PR 660"]);
  assert.equal(home.landedWeek, 4);
});

test("one bounded GitHub read lists the week's merges and leaves Dependabot out", async () => {
  const calls = [];
  const rows = [["bcm", 1], ["app/dependabot", 2], ["dependabot[bot]", 3]].map(([login, number]) => ({ number, title: `PR ${number}`, mergedAt: "2026-12-29T10:00:00Z", author: { login } }));
  const run = async (_file, argv) => { calls.push(argv); return { status: 0, stderr: "", stdout: JSON.stringify(argv[0] === "repo" ? { nameWithOwner: "o/r", defaultBranchRef: { name: "master" }, viewerPermission: "READ" } : rows) }; };
  assert.deepEqual(await listMerged("/repo", Date.parse("2026-12-23T12:00:00Z"), run), { prs: [{ number: 1, title: "PR 1", at: Date.parse("2026-12-29T10:00:00Z") }], capped: false });
  assert.equal(calls.length, 2);
  assert.match(calls[1].join(" "), /--state merged --base master --search merged:>=2026-12-23 --limit 200 /);
});

test("the merged list is read once per five minutes, survives a failure, and says when it is missing or full", async () => {
  let calls = 0, answer = async () => ({ prs: [{ number: 1, title: "a", at: NOW }], capped: false });
  const read = createFactoryMerges(() => { calls++; return answer(); });
  const cfg = { project: "p" };
  assert.deepEqual(read(cfg, NOW), { prs: [], from: "tasks", refreshing: true });
  await settle();
  assert.deepEqual([read(cfg, NOW + 1000).prs.length, read(cfg, NOW + 2000).from, calls], [1, undefined, 1]);
  answer = async () => { throw new Error("offline"); };
  assert.equal(read(cfg, NOW + MERGES_FRESH_MS).prs.length, 1);
  await settle();
  assert.deepEqual([read(cfg, NOW + MERGES_FRESH_MS + 1000).prs.length, calls], [1, 2], "a failed read is not repeated at once");
  answer = async () => ({ prs: [], capped: true });
  assert.equal(read(cfg, NOW + MERGES_KEPT_MS).from, "tasks", "an hour-old list no longer counts");
  await settle();
  assert.equal(read(cfg, NOW + MERGES_KEPT_MS + 1).from, "capped");
});
