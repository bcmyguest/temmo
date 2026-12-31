// The operator's closing backfill (docs/threads.md "Backfill"): counts without a write, one run closed, that run reopened.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DAY_MS } from "../lib/archive-idle.ts";
import { readJson } from "../lib/store.ts";
import { closeBacklog, closingCounts, reopenRun, waitingFrom } from "../tools/backfill-closing.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const item = (id, reason, project = "demo") => ({ id, project, reason });

/** An in-memory thread store that stamps like the bus. */
function bus(rows, { old = false } = {}) {
  const threads = new Map(rows.map(row => [row.id, { status: "active", closedReason: null, updatedAt: 1, ...row }]));
  let stamp = NOW;
  const client = {
    get: async id => { if (!threads.has(id)) throw Object.assign(new Error("Unknown thread"), { status: 404 }); return { ...threads.get(id) }; },
    update: async (id, fields) => {
      const row = Object.assign(threads.get(id), { status: fields.status, updatedAt: ++stamp });
      if (!old) row.closedReason = fields.closedReason ?? "reopened";
      return { ...row };
    },
  };
  return { threads, clientOf: () => client, client, state: id => threads.get(id).status };
}

test("the counts are split by reason, project and hold", () => {
  const plan = { close: [item("a", "merged"), item("b", "quiet"), item("c", "quiet", "other")], held: [{ id: "d", project: "other", hold: "unread" }, { id: "e", project: "other", hold: "pinned" }], unread: [] };
  const none = { pinned: 0, watched: 0, waiting: 0, unread: 0 };
  assert.deepEqual(closingCounts(plan), {
    total: { merged: 1, quiet: 2, held: { ...none, unread: 1, pinned: 1 } },
    projects: { demo: { merged: 1, quiet: 1, held: none }, other: { merged: 0, quiet: 1, held: { ...none, unread: 1, pinned: 1 } } },
  });
});

test("undo reopens every thread the last run closed, run by run", async (t) => {
  const file = join(tempDir(t, "temmo-close-"), "backfill.json");
  const store = bus([{ id: "a" }, { id: "b", status: "snoozed" }, { id: "c" }]);
  assert.deepEqual(await closeBacklog([item("a", "merged"), item("b", "quiet")], { file, clientOf: store.clientOf, now: NOW }), { closed: 2, "changed meanwhile": 0 });
  assert.equal(store.threads.get("a").closedReason, "merged");
  assert.deepEqual(await closeBacklog([item("a", "merged"), item("c", "quiet")], { file, clientOf: store.clientOf, now: NOW }), { closed: 1, "changed meanwhile": 1 });
  assert.deepEqual(await reopenRun({ file, clientOf: store.clientOf }), { reopened: 1, "changed since": 0 });
  assert.deepEqual([store.state("a"), store.state("c")], ["archived", "active"]);
  assert.deepEqual(await reopenRun({ file, clientOf: store.clientOf }), { reopened: 2, "changed since": 0 });
  assert.deepEqual([store.state("a"), store.state("b")], ["active", "snoozed"]);
  assert.deepEqual(await reopenRun({ file, clientOf: store.clientOf }), { reopened: 0, "changed since": 0 });
});

test("a run that closes nothing leaves the last one to undo", async (t) => {
  const file = join(tempDir(t, "temmo-close-"), "backfill.json");
  const store = bus([{ id: "a" }]);
  await closeBacklog([item("a", "merged")], { file, clientOf: store.clientOf, now: NOW });
  await closeBacklog([], { file, clientOf: store.clientOf, now: NOW });
  assert.equal((await reopenRun({ file, clientOf: store.clientOf })).reopened, 1);
});

test("undo leaves a thread that changed since, and finds one whose close was cut before its stamp was saved", async (t) => {
  const file = join(tempDir(t, "temmo-close-"), "backfill.json");
  const store = bus([{ id: "a" }, { id: "b" }, { id: "c" }]);
  const { update } = store.client;
  store.client.update = async (id, fields) => { const row = await update(id, fields); if (id === "c") throw new Error("bus down"); return row; };
  await assert.rejects(closeBacklog([item("a", "merged"), item("b", "merged"), item("c", "merged")], { file, clientOf: store.clientOf, now: NOW }), /bus down/);
  store.client.update = update;
  store.threads.get("a").updatedAt += 1;
  assert.deepEqual(await reopenRun({ file, clientOf: store.clientOf }), { reopened: 2, "changed since": 1 });
  assert.deepEqual(["a", "b", "c"].map(store.state), ["archived", "active", "active"]);
});

test("an undo the bus cuts keeps what is left to undo", async (t) => {
  const file = join(tempDir(t, "temmo-close-"), "backfill.json");
  const store = bus([{ id: "a" }, { id: "b" }]);
  await closeBacklog([item("a", "merged"), item("b", "merged")], { file, clientOf: store.clientOf, now: NOW });
  const { get } = store.client;
  store.client.get = async id => { if (id === "a") throw new Error("bus down"); return get(id); };
  await assert.rejects(reopenRun({ file, clientOf: store.clientOf }), /bus down/);
  store.client.get = get;
  await reopenRun({ file, clientOf: store.clientOf });
  assert.deepEqual([store.state("a"), store.state("b")], ["active", "active"]);
});

test("a bus from before the closing reason stops the run at its first thread, which undo reopens", async (t) => {
  const file = join(tempDir(t, "temmo-close-"), "backfill.json");
  const store = bus([{ id: "a" }, { id: "b" }], { old: true });
  await assert.rejects(closeBacklog([item("a", "merged"), item("b", "merged")], { file, clientOf: store.clientOf, now: NOW }), /older bus/);
  assert.deepEqual([store.state("a"), store.state("b")], ["archived", "active"]);
  assert.equal(readJson(file).closed.length, 1);
  assert.equal((await reopenRun({ file, clientOf: store.clientOf })).reopened, 1);
});

test("closing and undoing nothing writes no file", async (t) => {
  const file = join(tempDir(t, "temmo-close-"), "backfill.json");
  await closeBacklog([], { file, clientOf: () => null, now: NOW });
  await reopenRun({ file, clientOf: () => null });
  assert.equal(existsSync(file), false);
});

test("an open prompt waits until it is answered, ended or lapsed, or its sender moved on", () => {
  const from = "claude", session = "0000000000000001", id = "abcdefabcdef", time = NOW / 1000 - 100;
  const event = (fields, at = time) => ({ id: "1", time: at, title: "", message: JSON.stringify({ v: 1, from, session, ...fields }) });
  const ask = (more = {}) => event({ kind: "approval", id, tool: "Bash", summary: "ls", harness: "claude", expiresAt: NOW + DAY_MS, ...more });
  const waits = events => waitingFrom(events, NOW).length;
  assert.equal(waits([ask()]), 1);
  assert.equal(waits([ask({ expiresAt: NOW - 1 })]), 0);
  assert.equal(waits([ask(), event({ kind: "approval-end", id, reason: "allowed" })]), 0);
  assert.equal(waits([ask(), event({ kind: "msg", to: "all", body: "done" }, time + 5)]), 0);
});
