// The server's last-opened time per thread per operator (docs/threads.md "Unread"): it survives a restart, is kept per
// signed-in login, only moves forward, clears on open, and an operator's own newest post raises the baseline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { seenFile, threadSeen } from "../lib/thread-seen.ts";
import { isUnread } from "../web/lib/thread-unread.js";
import { projectThreads } from "../web/server/threads.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ID = (n) => "th_" + String(n).padStart(16, "0");

test("last-opened round trips through the file, survives a restart, and never moves back", (t) => {
  const file = seenFile(tempDir(t, "temmo-seen-"), "demo");
  const first = threadSeen(file);
  assert.deepEqual(first.read("alice"), {});
  assert.equal(first.mark("alice", ID(1), 1000), 1000);
  const restarted = threadSeen(file);
  assert.equal(restarted.read("alice")[ID(1)], 1000);
  assert.equal(restarted.mark("alice", ID(1), 900), 1000, "an older open does not move the mark back");
  assert.equal(restarted.read("bob")[ID(1)], undefined, "each signed-in login keeps its own times");
});

function storeWith(events) {
  const threads = [
    { id: ID(1), project: "demo", title: "A", status: "active", sessions: [], createdAt: 1, updatedAt: 1 },
    { id: ID(2), project: "demo", title: "B", status: "active", sessions: [], createdAt: 1, updatedAt: 1 },
  ];
  return {
    list: async () => threads,
    get: async id => ({ ...threads.find(t => t.id === id) }), update: async () => ({}), sync: async () => ({}), create: async () => ({}),
    moveSession: async () => ({}), attachPr: async () => ({}), detachPr: async () => ({}),
    messages: async (id, { limit }) => ({ events: (events[id] || []).slice(-limit), more: false }),
  };
}
const post = (id, time, from) => ({ id: String(id), time, message: encodeEnvelope("msg", { from, body: "hi" }, "json") });

test("another peer's post makes the thread unread until this operator opens it; an operator's post does not", async (t) => {
  const seen = threadSeen(seenFile(tempDir(t, "temmo-seen-ui-"), "demo"));
  const events = { [ID(1)]: [post(7, 500, "claude")], [ID(2)]: [post(8, 600, "operator")] };
  const threads = projectThreads({ project: "demo", stateDir: tempDir(t, "temmo-seen-state-"), peers: [] },
    { env: {}, client: storeWith(events), delayMs: 0, seen });
  await threads.refresh();
  const [a, b] = threads.list("alice");
  assert.equal(a.lastPostAt, 500);
  assert.equal(b.lastPostAt, null);
  assert.equal(b.ownPostAt, 600, "the operator's newest post is kept as the baseline");
  assert.equal(isUnread(a, []), true);
  assert.equal(isUnread(b, []), false);
  // F5: opening clears the unread state on the next list, without a reload.
  await threads.handle({ op: "seen", thread: ID(1) }, { operator: "alice" });
  assert.equal(isUnread(threads.list("alice")[0], []), false);
});

test("marks are per signed-in login: one operator opening a thread does not clear it for another", async (t) => {
  const seen = threadSeen(seenFile(tempDir(t, "temmo-seen-logins-"), "demo"));
  const threads = projectThreads({ project: "demo", stateDir: tempDir(t, "temmo-seen-logins-state-"), peers: [] },
    { env: {}, client: storeWith({ [ID(1)]: [post(7, 500, "claude")] }), delayMs: 0, seen });
  await threads.refresh();
  await threads.handle({ op: "seen", thread: ID(1) }, { operator: "alice" });
  assert.equal(isUnread(threads.list("alice")[0], []), false);
  assert.equal(isUnread(threads.list("bob")[0], []), true, "bob still sees the post as unread");
  assert.equal(threads.list("bob")[0].seenAt, null);
});
