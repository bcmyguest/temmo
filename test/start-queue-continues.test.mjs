// The queue's list names the session a queued start continues (request.continue -> continues), so a layer above can
// see that a continue already waits instead of offering a second one (web/server/recover.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { createStartQueue } from "../lib/start-queue.ts";

test("list names the session a queued start continues", () => {
  const q = createStartQueue({ limits: () => ({ codex: 1 }), inUse: () => 1 });
  q.open();
  const signal = new AbortController().signal;
  q.wait("a", { request: { project: "demo", continue: "codex#00000000000000aa" }, harness: "codex", queuedAt: 1 }, signal);
  q.wait("b", { request: { project: "demo" }, harness: "codex", queuedAt: 2 }, signal);
  const [first, second] = q.list();
  assert.equal(first.continues, "codex#00000000000000aa", "the queued continue names the session it continues");
  assert.equal("continues" in second, false, "a start that continues nothing names none");
});

test("a recovered queued start keeps naming the session it continues", () => {
  const q = createStartQueue({ limits: () => ({ codex: 1 }), inUse: () => 0 });
  q.expect("old", { request: { project: "demo", continue: "codex#00000000000000bb" }, harness: "codex", queuedAt: 1 });
  q.open();
  assert.equal(q.list()[0].continues, "codex#00000000000000bb");
});
