// Where a helper's thread shows (docs/threads.md "Helpers"): inside its parent's thread, never as a thread of its own, unless it waits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capFleet, projectFleet } from "../web/lib/fleet-threads.ts";
import { linkHelpers } from "../web/lib/helper-threads.ts";
import { inactiveThreads, sidebarSections } from "../web/lib/thread-groups.ts";

const NOW = 1_800_000_000_000;
const thread = (id, fields = {}) => ({ id, title: "Title " + id, sessions: ["claude#" + id], status: "active", createdAt: NOW - 9_000_000, updatedAt: NOW - 1000, ...fields });
const agent = (id, fields = {}) => ({ id: "claude#" + id, peer: "claude", online: true, ...fields });
const WORKING = { lastActivityAt: NOW - 1000 };
const WAITING = { pending: [{ id: "q", blocking: true, expiresAt: NOW + 60_000 }] };

function link(projects) {
  return linkHelpers(Object.entries(projects).map(([project, { threads, agents = [] }]) => ({ project, threads, rows: projectFleet(project, threads, agents, [], NOW) })));
}
const two = (helper, seat, root = {}) => link({
  app: { threads: [thread("root", root)], agents: [agent("root")] },
  lib: { threads: [thread("help", { parentThreadId: "root", ...helper }), thread("own")], agents: [agent("help", seat), agent("own")] },
});
const ids = rows => rows.map(row => row.id);
const mine = (threads, agents = []) => Object.fromEntries(Object.entries(sidebarSections(threads, agents, NOW).mine).filter(([, rows]) => rows.length).map(([id, rows]) => [id, ids(rows)]));

test("a helper in another project is listed inside its parent's thread and leaves the list of every project", () => {
  const { threads, fleet } = two({}, WORKING);
  const [root] = threads.get("app");
  assert.deepEqual(root.helpers.map(({ id, project, title, state }) => ({ id, project, title, state })), [{ id: "help", project: "lib", title: "Title help", state: "working" }]);
  assert.deepEqual(ids(fleet).sort(), ["own", "root"]);
  assert.equal(fleet.find(row => row.id === "root").state, "working", "the work goes on in the helper");
  assert.deepEqual(threads.get("lib")[0].parent, { id: "root", project: "app", title: "Title root" });
});

test("a waiting helper keeps a row of its own everywhere until it is answered", () => {
  const { threads, fleet } = two({}, WAITING);
  assert.equal(fleet.find(row => row.id === "help").state, "waiting");
  assert.deepEqual(mine(threads.get("lib"), [agent("help", WAITING), agent("own")]), { waiting: ["help"], active: ["own"] });
});

test("a helper's news is not the operator's: it never counts as unread", () => {
  const { fleet } = two({ lastPostAt: NOW }, {});
  assert.equal(capFleet(fleet).unread, 0);
});

test("a project's sidebar keeps the helpers of other projects apart, and drops the ones its own threads show", () => {
  const { threads } = two({}, WORKING);
  const sections = sidebarSections(threads.get("lib"), [agent("help", WORKING), agent("own")], NOW);
  assert.deepEqual(ids(sections.helpers), ["help"]);
  assert.deepEqual(mine(threads.get("lib"), [agent("help", WORKING), agent("own")]), { active: ["own"] });
  const inside = link({ app: { threads: [thread("root"), thread("help", { parentThreadId: "root" })], agents: [agent("root"), agent("help", WORKING)] } }).threads.get("app");
  assert.deepEqual(mine(inside, [agent("root"), agent("help", WORKING)]), { working: ["root"] });
  assert.deepEqual(sidebarSections(inside, [], NOW).helpers, []);
});

test("a live helper under an archived parent stays in reach", () => {
  const { threads, fleet } = two({}, WORKING, { status: "archived" });
  assert.deepEqual(ids(fleet).sort(), ["help", "own"]);
  const inside = link({ app: { threads: [thread("root", { status: "archived" }), thread("help", { parentThreadId: "root" })], agents: [agent("help")] } }).threads.get("app");
  assert.deepEqual(ids(sidebarSections(inside, [agent("help")], NOW).helpers), ["help"]);
  assert.equal(threads.get("lib")[0].parent.title, "Title root");
});

test("a helper of a helper shows under the first thread; a pinned one, a loop and an unknown parent stay out", () => {
  const { threads, fleet } = link({ app: { threads: [
    thread("root"), thread("a", { parentThreadId: "root" }), thread("b", { parentThreadId: "a" }), thread("pin", { parentThreadId: "root", pinned: true }),
    thread("x", { parentThreadId: "y" }), thread("y", { parentThreadId: "x" }), thread("lost", { parentThreadId: "nowhere" }),
  ] } });
  const by = new Map(threads.get("app").map(row => [row.id, row]));
  assert.deepEqual(ids(by.get("root").helpers).sort(), ["a", "b"]);
  assert.deepEqual(ids(fleet).sort(), ["pin", "root", "x", "y"]);
  assert.deepEqual(by.get("lost").parent, { id: "nowhere" });
  assert.deepEqual(ids(sidebarSections(threads.get("app"), [], NOW).helpers), ["lost"]);
});

test("many helpers are capped, the live ones first, with the full count", () => {
  const helpers = Array.from({ length: 40 }, (_, n) => thread("h" + n, { parentThreadId: "root", updatedAt: NOW - n * 1000 }));
  const [root] = link({ app: { threads: [thread("root"), ...helpers], agents: [agent("h39", WORKING)] } }).threads.get("app");
  assert.equal(root.helperCount, 40);
  assert.equal(root.helpers.length, 20);
  assert.equal(root.helpers[0].id, "h39");
});

test("Archive inactive leaves a thread whose helper still works or waits", () => {
  const old = { updatedAt: NOW - 90 * 3_600_000, sessions: [] };
  assert.deepEqual(ids(inactiveThreads(two({}, WORKING, old).threads.get("app"), [], NOW)), []);
  const quiet = link({ app: { threads: [thread("root", old), thread("help", { ...old, parentThreadId: "root" })] } });
  assert.deepEqual(ids(inactiveThreads(quiet.threads.get("app"), [], NOW)), ["root", "help"]);
});
