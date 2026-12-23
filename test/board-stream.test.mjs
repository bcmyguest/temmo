// Tasks and Pull requests read view=board: every row of the plain project stream, without what only the Teams page draws.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { payloadFixture } from "./helpers/payload-fixture.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const stateOf = (t, ui, query) => {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  return firstUpdate(ui.events(new Request(`${base}/api/events?frames=agui&${query}`, { signal: ctrl.signal })), "state");
};

async function loadStreamOf() {
  await swc.loadBindings();
  const { code } = await swc.transform(readFileSync(new URL("../web/app/chat-api.js", import.meta.url), "utf8"), { module: { type: "commonjs" } });
  const exports = {};
  new Function("require", "exports", code)(() => ({}), exports);
  return exports.streamOf;
}

test("Tasks and Pull requests ask for the board stream; Teams keeps the plain one", async () => {
  const streamOf = await loadStreamOf();
  const query = selected => streamOf({ project: "demo", ...selected }).requested;
  assert.equal(query({ level: "tasks" }), "project=demo&view=board");
  assert.equal(query({ level: "pull-requests" }), "project=demo&view=board");
  assert.equal(query({ level: "patterns" }), "project=demo");
  assert.equal(query({ level: "project" }), "project=demo&view=activity");
});

test("the board stream keeps every row and count of the plain stream at under half its size", async t => {
  const { ui } = await payloadFixture(t);
  const [plain, board] = [await stateOf(t, ui, "project=demo"), await stateOf(t, ui, "project=demo&view=board")];
  assert.equal(plain.runs.length, 20);
  assert.equal(plain.runs[0].handoffs.length, 12);
  assert.ok(plain.templates.length > 0 && plain.patterns.length > 0);
  const expected = {
    ...plain, templates: [],
    runs: plain.runs.map(({ handoffs: _handoffs, definition: _definition, ...run }) => run),
    patterns: plain.patterns.map(({ dot: _dot, handoffs: _handoffs, ...pattern }) => pattern),
  };
  assert.deepEqual(board, expected);
  const size = state => JSON.stringify(state).length;
  assert.ok(size(board) < size(plain) / 2, `${size(board)} of ${size(plain)} bytes`);
});

test("a page without the board parameter still gets a run's handoff log beside an open board", async t => {
  const { ui } = await payloadFixture(t);
  const [board, plain] = await Promise.all([stateOf(t, ui, "project=demo&view=board"), stateOf(t, ui, "project=demo")]);
  assert.equal(board.runs[0].handoffs, undefined);
  assert.equal(plain.runs[0].handoffs.length, 12);
});
