// The project switcher and Home's project rows: what is running in each project, so the operator can pick one
// without opening it first (web/app/thread-sidebar.tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { keepRow, projectGroups, projectRows, projectSummary, rowOrder } from "../web/lib/project-rows.js";

test("a row carries each project's running, inactive and waiting counts", () => {
  const rows = projectRows(
    [{ id: "alpha", waiting: 2 }, { id: "beta" }, { id: "gamma", paused: true }],
    { alpha: { running: 3, inactive: 1 }, beta: { running: 0, inactive: 4 }, gamma: { running: 1, inactive: 0 } },
  );
  assert.deepEqual(rows, [
    { id: "alpha", paused: false, running: 3, inactive: 1, waiting: 2 },
    { id: "beta", paused: false, running: 0, inactive: 4, waiting: 0 },
    { id: "gamma", paused: true, running: 1, inactive: 0, waiting: 0 },
  ]);
});

test("a project the snapshot has no counts for reads 0, never undefined", () => {
  const [row] = projectRows([{ id: "alpha" }], {});
  assert.deepEqual(row, { id: "alpha", paused: false, running: 0, inactive: 0, waiting: 0 });
  // A malformed count is ignored the same way, so the row never renders "NaN running".
  const [odd] = projectRows([{ id: "alpha", waiting: null }], { alpha: { running: "3", inactive: null } });
  assert.deepEqual(odd, { id: "alpha", paused: false, running: 0, inactive: 0, waiting: 0 });
});

test("the row's summary names running first, and is empty for a project with no session", () => {
  assert.equal(projectSummary({ running: 3, inactive: 1 }), "3 running · 1 idle");
  assert.equal(projectSummary({ running: 0, inactive: 2 }), "2 idle");
  assert.equal(projectSummary({ running: 1, inactive: 0 }), "1 running");
  assert.equal(projectSummary({ running: 0, inactive: 0 }), "");
  assert.equal(projectSummary(undefined), "");
});

const PROJECTS = [["delta", 0], ["beta", 1], ["alpha", 0], ["gamma", 3], ["epsilon", 0], ["zeta", 0], ["eta", 0], ["theta", 0]].map(([id, waiting]) => ({ id, waiting }));
const ids = groups => Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, rows.map(row => row.id)]));

test("the Projects page lists what waits, then what was opened last, then the rest by name", () => {
  assert.deepEqual(ids(projectGroups(PROJECTS, ["zeta", "gamma", "gone", "alpha"])), {
    waiting: ["gamma", "beta"], opened: ["zeta", "alpha"], others: ["delta", "epsilon", "eta", "theta"],
  });
  assert.deepEqual(ids(projectGroups(PROJECTS, ["zeta"], " ETA ")), { waiting: ["beta"], opened: ["zeta"], others: ["eta", "theta"] });
  assert.deepEqual(ids(projectGroups(PROJECTS, [], "a t")), { waiting: ["beta"], opened: [], others: ["delta", "eta", "theta", "zeta"] });
});

test("the row holds every waiting project and the four opened last", () => {
  assert.deepEqual(rowOrder(PROJECTS, ["zeta", "beta", "eta", "alpha", "delta", "theta"]), ["gamma", "beta", "zeta", "eta", "alpha", "delta"]);
});

test("a kept order drops closed projects and gains the picked one, without sorting again", () => {
  assert.deepEqual(keepRow(["zeta", "gone", "beta"], PROJECTS, "beta"), ["zeta", "beta"]);
  assert.deepEqual(keepRow(["zeta", "beta"], PROJECTS, "alpha"), ["alpha", "zeta", "beta"]);
  assert.deepEqual(keepRow(["zeta"], PROJECTS, "unknown"), ["zeta"]);
});
