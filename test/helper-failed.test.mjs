// A failed helper shows on its parent's row until the operator opens it or it runs again (docs/threads.md "Helpers").
import assert from "node:assert/strict";
import { test } from "node:test";
import { capFleet, fleetGroups, projectFleet } from "../web/lib/fleet-threads.ts";
import { linkHelpers } from "../web/lib/helper-threads.ts";

const NOW = 1_800_000_000_000;
const FAILED_AT = NOW - 60_000;
const CRASH = { online: false, offlineReason: "Its process ended", offlineAt: FAILED_AT };
const thread = (id, fields = {}) => ({ id, title: "Title " + id, sessions: ["claude#" + id], status: "active", createdAt: NOW - 9_000_000, updatedAt: NOW - 1000, ...fields });
const agent = (id, fields = {}) => ({ id: "claude#" + id, peer: "claude", online: true, ...fields });

function show(seat, helper = {}, root = {}) {
  const projects = [["app", [thread("root", root)], [agent("root")]], ["lib", [thread("help", { parentThreadId: "root", ...helper })], [agent("help", seat)]]];
  const { threads, fleet } = linkHelpers(projects.map(([project, own, agents]) => ({ project, threads: own, rows: projectFleet(project, own, agents, [], NOW) })));
  return { parent: threads.get("app")[0], fleet, row: fleet.find(item => item.id === "root") };
}

test("a failed helper counts on its parent's thread and on its row in every project", () => {
  const { parent, row, fleet } = show(CRASH);
  assert.equal(parent.helpersFailed, 1);
  assert.equal(row.helpersFailed, 1);
  assert.equal(fleet.length, 1, "the parent's row stands for it");
});

test("opening the helper clears it, unless it opened before the failure", () => {
  assert.equal(show(CRASH, { seenAt: FAILED_AT + 1 }).parent.helpersFailed, undefined);
  assert.equal(show(CRASH, { seenAt: FAILED_AT - 1 }).parent.helpersFailed, 1);
});

test("a helper that runs again is resolved", () => {
  assert.equal(show({ online: true }).parent.helpersFailed, undefined);
});

test("opening the parent does not clear it", () => {
  assert.equal(show(CRASH, {}, { seenAt: NOW }).parent.helpersFailed, 1);
});

test("a failed helper under an archived parent keeps a row of its own", () => {
  const { fleet } = show(CRASH, {}, { status: "archived" });
  assert.deepEqual(fleet.map(item => item.id), ["help"]);
});

test("the cap keeps a parent with a failed helper, ahead of the quiet threads", () => {
  const { row } = show(CRASH);
  const quiet = Array.from({ length: 30 }, (_, n) => ({ ...row, id: "q" + n, at: NOW + n, helpersFailed: undefined }));
  const { threads } = capFleet([...quiet, row]);
  assert.ok(threads.includes(row));
  assert.equal(fleetGroups(threads).recent[0].id, "root");
});

test("more failures than the list holds are all counted", () => {
  const helpers = Array.from({ length: 25 }, (_, n) => thread("h" + n, { parentThreadId: "root" }));
  const own = [thread("root"), ...helpers], agents = helpers.map(item => agent(item.id, CRASH));
  const { threads } = linkHelpers([{ project: "app", threads: own, rows: projectFleet("app", own, agents, [], NOW) }]);
  assert.equal(threads.get("app")[0].helpersFailed, 25);
});
