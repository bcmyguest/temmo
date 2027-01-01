// What the UI server reads from its stored history before it can answer: every deploy restarts it, and a page opened then waits.
import assert from "node:assert/strict";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { test } from "node:test";
import { activityTopic, broadcastTopic, loadConfig } from "../lib/config.ts";
import { HISTORY_LIMIT } from "../web/server/hub.ts";
import { historyFile, openHistory } from "../web/server/history.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const OLD = HISTORY_LIMIT + 1500;

const rows = (topic, message) => Array.from({ length: OLD }, (_, i) => ({ id: `e${i}`, time: 1000 + i, event: "message", topic, message: message(i) }));

/** Counts the rows each topic's history reads return. */
function countReads(t) {
  const read = new Map();
  const { all } = StatementSync.prototype;
  t.mock.method(StatementSync.prototype, "all", function (...args) {
    const found = all.apply(this, args);
    if (found[0]?.payload) read.set(args[0], (read.get(args[0]) ?? 0) + found.length);
    return found;
  });
  return read;
}

test("a start reads only the newest activity, and every project post so an open prompt is kept", async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "alice" }));
  const activity = activityTopic(cfg.project), posts = broadcastTopic(cfg.project);
  const stored = openHistory(cfg);
  stored.add(activity, rows(activity, i => "row " + i));
  stored.add(posts, rows(posts, i => "post " + i));
  stored.close();
  const read = countReads(t);
  const ui = createUi({ cfg });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  await firstUpdate(ui.events(new Request(`${base}/api/events?project=${cfg.project}&view=activity`, { signal: ctrl.signal })), "state");
  assert.ok(read.get(activity) <= HISTORY_LIMIT, `${read.get(activity)} activity rows read`);
  // test/decision-stays-listed.test.mjs holds what this full read is for.
  assert.ok(read.get(posts) >= OLD, `${read.get(posts)} posts read`);
});

test("opening the history finds rows under the old topic name by index, not by reading every row", t => {
  const cfg = loadConfig(peerEnv({ url: "http://127.0.0.1:9" }, { peer: "alice" }));
  const ran = [];
  const { exec } = DatabaseSync.prototype;
  t.mock.method(DatabaseSync.prototype, "exec", function (sql) { ran.push(sql); return exec.call(this, sql); });
  openHistory(cfg).close();
  const db = new DatabaseSync(historyFile(cfg));
  t.after(() => db.close());
  const moves = ran.flatMap(sql => sql.split(";")).filter(sql => /^\s*(UPDATE|DELETE)/.test(sql));
  assert.equal(moves.length, 2);
  for (const sql of moves) assert.match(db.prepare("EXPLAIN QUERY PLAN " + sql).all().map(step => step.detail).join("\n"), /^SEARCH events/);
});
