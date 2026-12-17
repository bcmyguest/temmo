// The server's last-opened time per thread per operator (docs/threads.md "Unread"): it survives a restart, is kept per
// operator, only moves forward, and an operator's own post never makes its thread unread.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { seenFile, threadSeen } from "../lib/thread-seen.ts";
import { projectThreads } from "../web/server/threads.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ID = (n) => "th_" + String(n).padStart(16, "0");

test("last-opened round trips through the file, survives a restart, and never moves back", (t) => {
  const file = seenFile(tempDir(t, "temmo-seen-"), "demo");
  const first = threadSeen(file, "alice");
  assert.deepEqual(first.read(), {});
  assert.equal(first.mark(ID(1), 1000), 1000);
  const restarted = threadSeen(file, "alice");
  assert.equal(restarted.read()[ID(1)], 1000);
  assert.equal(restarted.mark(ID(1), 900), 1000, "an older open does not move the mark back");
  assert.equal(threadSeen(file, "bob").read()[ID(1)], undefined, "each operator keeps its own times");
});

test("opening a thread marks it, and only other people's posts after that make it unread", async (t) => {
  const seen = threadSeen(seenFile(tempDir(t, "temmo-seen-ui-"), "demo"), "alice");
  const post = (id, time, from) => ({ id: String(id), time, message: encodeEnvelope("msg", { from, body: "hi" }, "json") });
  const events = { [ID(1)]: [post(7, 500, "claude")], [ID(2)]: [post(8, 600, "operator")] };
  const store = {
    list: async () => [{ id: ID(1), project: "demo", title: "A", status: "active", sessions: [], createdAt: 1, updatedAt: 1 },
      { id: ID(2), project: "demo", title: "B", status: "active", sessions: [], createdAt: 1, updatedAt: 1 }],
    get: async id => ({ id, project: "demo" }), update: async () => ({}), sync: async () => ({}), create: async () => ({}),
    moveSession: async () => ({}), attachPr: async () => ({}), detachPr: async () => ({}),
    messages: async (id, { limit }) => ({ events: (events[id] || []).slice(-limit), more: false }),
  };
  const threads = projectThreads({ project: "demo", stateDir: tempDir(t, "temmo-seen-state-"), peers: [] },
    { env: {}, client: store, delayMs: 0, seen });
  await threads.refresh();
  const [a, b] = threads.list();
  assert.equal(a.lastPostAt, 500, "a post by another peer is the newest activity");
  assert.equal(b.lastPostAt, null, "the operator's own post counts as read");
  assert.equal(a.seenAt, null);
  assert.deepEqual(await threads.handle({ op: "seen", thread: ID(1) }).then(r => ({ thread: r.thread })), { thread: ID(1) });
  assert.equal(threads.list()[0].seenAt, threads.list().find(x => x.id === ID(1)).seenAt);
  assert.ok(threads.list().find(x => x.id === ID(1)).seenAt > 0);
});
