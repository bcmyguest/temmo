import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeLines, overlayLines, toGraph } from "../web/lib/pattern-graph.js";
import { handoffKey, liveLine, runOverlay } from "../web/lib/pattern-view.js";

const definition = {
  roles: [{ id: "lead", harness: "claude" }, { id: "implementer", harness: "claude", count: 2 }, { id: "reviewer", harness: "cursor" }],
  handoffs: [
    { from: "lead", to: "implementer", on: "scope", required: false },
    { from: "implementer", to: "reviewer", on: "diff", required: true },
    { from: "reviewer", to: "implementer", on: "changes requested", required: false, cap: 3 },
    { from: "reviewer", to: "done", on: "approved", required: true },
  ],
};

const run = {
  id: "abc123", pattern: "fix-and-review", status: "running", active: "implementer", definition,
  sessions: { lead: "claude#aaaa1111", implementer: "claude#bbbb2222", reviewer: "cursor#cccc3333" },
  instances: { implementer: ["claude#bbbb2222", "claude#dddd4444"] },
  live: [{ role: "implementer", index: 0 }, { role: "implementer", index: 1 }, { role: "reviewer", index: 0 }],
  handoffs: [
    { seq: 1, from: "lead", to: "implementer", on: "scope", at: 1 },
    { seq: 2, from: "implementer", to: "reviewer", on: "diff", at: 2 },
    { seq: 3, from: "reviewer", to: "implementer", on: "changes requested", at: 3 },
    { seq: 4, from: "implementer", to: "reviewer", on: "diff", at: 4 },
  ],
};

test("runOverlay lists every live instance's address, instance 0 falling back to the sessions map", () => {
  const overlay = runOverlay(run);
  assert.deepEqual(overlay.live.get("implementer"), [
    { index: 0, address: "claude#bbbb2222" },
    { index: 1, address: "claude#dddd4444" },
  ]);
  assert.deepEqual(overlay.live.get("reviewer"), [{ index: 0, address: "cursor#cccc3333" }]);
  assert.equal(overlay.live.has("lead"), false);

  const fallback = runOverlay({ ...run, instances: undefined, live: [{ role: "lead", index: 0 }] });
  assert.deepEqual(fallback.live.get("lead"), [{ index: 0, address: "claude#aaaa1111" }]);
});

test("runOverlay marks no role live once the run is no longer running, but keeps its path", () => {
  const overlay = runOverlay({ ...run, status: "done", live: [] });
  assert.equal(overlay.live.size, 0);
  assert.equal(overlay.latest, handoffKey(run.handoffs[3]));
});

test("runOverlay names the newest handoff's edge and keeps each fired edge's seqs in log order", () => {
  const overlay = runOverlay(run);
  assert.equal(overlay.latest, handoffKey(run.handoffs[3]));
  assert.deepEqual(overlay.path.get(handoffKey(run.handoffs[1])), [2, 4]);
  assert.deepEqual(overlay.path.get(handoffKey(run.handoffs[0])), [1]);
  assert.equal(overlay.path.has(handoffKey(definition.handoffs[3])), false);
});

test("runOverlay on no run is empty", () => {
  const overlay = runOverlay(null);
  assert.equal(overlay.live.size, 0);
  assert.equal(overlay.latest, null);
  assert.equal(overlay.path.size, 0);
});

test("overlayLines adds the fired seqs after the kind and the cap, newest three only", () => {
  const graph = toGraph(definition);
  assert.deepEqual(overlayLines(graph.edges[2], [3]), ["changes req…", "pair · 1/3 · #3"]);
  assert.deepEqual(overlayLines(graph.edges[1], [2, 4]), ["diff", "pair · ×2 · #2 #4"]);
  assert.deepEqual(overlayLines(graph.edges[1], [1, 2, 3, 4]), ["diff", "pair · ×4 · … #2 #3 #4"]);
  // Without a firing, the label is the plain edge label.
  assert.deepEqual(overlayLines(graph.edges[1], []), edgeLines(graph.edges[1]));
});

test("liveLine shows each live instance's index and the first four characters of its address id", () => {
  assert.equal(liveLine(runOverlay(run).live.get("implementer")), "0·bbbb 1·dddd");
  assert.equal(liveLine(undefined), "");
});
