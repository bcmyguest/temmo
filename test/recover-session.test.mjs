// Which sessions show their saved work, and what Continue asks the runner for (web/server/recover.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverSession, savedView } from "../web/server/recover.ts";

const TARGET = "claude#00000000000000aa", NEXT = "claude#00000000000000bb";
const failed = { place: "openshell", project: "demo", harness: "claude", model: "claude-opus-5-5", status: "idle", lastReport: { outcome: "error", text: "" }, saved: { commits: 1, files: 1, names: ["a.ts"], at: 5 } };
const reject = (status, message) => { throw Object.assign(new Error(message), { status }); };
const call = (action, record, runner, succeed) => recoverSession(action, { target: TARGET, record, env: {}, runner: () => ({ queuedStarts: async () => ({ status: 200, body: { starts: [] } }), ...runner }), reject, succeed });

test("only a failed, cut or offline sandboxed session shows its saved work", () => {
  assert.deepEqual(savedView(failed, false), { savedWork: { text: "1 commit and 1 uncommitted file (a.ts)", at: 5 } });
  assert.deepEqual(savedView({ ...failed, saved: undefined, saveFailed: { at: 6, reason: "gone" } }, false), { savedWork: { failed: "gone" } });
  assert.ok(savedView({ ...failed, status: "running", lastReport: undefined }, true).savedWork, "a silent turn");
  for (const [why, record] of Object.entries({
    "no record": null, "on this machine": { ...failed, place: "worktree" }, "a new turn runs": { ...failed, status: "running" },
    succeeded: { ...failed, lastReport: { outcome: "success" } }, "stopped by a person": { ...failed, lastReport: { outcome: "cancelled" } }, "a team role": { ...failed, patternRun: "r1" }, "a builder": { ...failed, builder: "b1" },
  })) assert.deepEqual(savedView(record, false), {}, why);
});

test("Continue starts the same harness and model from the session and hands over its thread", async () => {
  const starts = [], moved = [];
  const answer = (value) => ({ start: async (input) => { starts.push(input); return value; } });
  const succeed = async (...pair) => { moved.push(pair); };
  assert.deepEqual(await call("continue", failed, answer({ status: 201, body: { session: NEXT } }), succeed), [201, { session: NEXT }]);
  const { prompt, ...input } = starts[0];
  assert.ok(prompt);
  assert.deepEqual(input, { project: "demo", harness: "claude", place: "openshell", continue: TARGET, system: false, model: "claude-opus-5-5" });
  assert.deepEqual(moved, [[TARGET, NEXT]]);

  assert.deepEqual(await call("continue", failed, answer({ status: 202, body: { detail: "waits" } }), succeed), [202, { detail: "waits" }]);
  assert.equal(moved.length, 1, "a queued start moves no thread yet");
  await assert.rejects(call("continue", failed, answer({ status: 409, body: { error: "limit" } }), succeed), { status: 409, message: "limit" });
  await assert.rejects(call("continue", failed, { start: async () => { throw new Error("down"); } }), { status: 503 });
  await assert.rejects(call("continue", null, answer({})), { status: 404 });
});

test("a second Continue is refused while the first one waits or starts, and allowed after it", async () => {
  let open;
  const waiting = { queuedStarts: async () => ({ status: 200, body: { starts: [{ continues: TARGET }] } }) };
  await assert.rejects(call("continue", failed, waiting), { status: 409, message: /already waits in the queue/ });
  const slow = { start: () => new Promise((resolve) => { open = () => resolve({ status: 201, body: { session: NEXT } }); }) };
  const first = call("continue", failed, slow);
  await assert.rejects(call("continue", failed, slow), { status: 409, message: /already starting/ });
  await new Promise(setImmediate);
  open();
  assert.equal((await first)[0], 201);
  const again = call("continue", failed, slow);
  await new Promise(setImmediate);
  open();
  assert.equal((await again)[0], 201);
});

test("Check again needs a session the runner still holds", async () => {
  const runner = { check: async () => ({ status: 200, body: { status: "offline", detail: "silent" } }) };
  assert.deepEqual(await call("check", failed, runner), [200, { status: "Still offline", detail: "silent" }]);
  await assert.rejects(call("check", { ...failed, status: "ended" }, runner), { status: 404 });
});
