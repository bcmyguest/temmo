// What an action's answer means to the operator: a failure is told apart from a success, with its reason and a next step.
import assert from "node:assert/strict";
import { test } from "node:test";
import { failureKey, readError, readResult, turnFailure } from "../web/lib/action-result.ts";

const told = failure => {
  for (const part of ["what", "why", "next"]) assert.ok(failure[part]?.trim(), part + " is said");
  return failure;
};

test("a refusal sent as HTTP success is a failure that carries the server's reason", () => {
  const refused = told(readResult("a2ui", { status: "Refused", why: "the thread has no branch to open a PR from" }, "Sent"));
  assert.equal(refused.ok, false);
  assert.equal(refused.why, "the thread has no branch to open a PR from");
  assert.equal(refused.retry, false, "the server closed the request, so the same answer cannot work");
});

test("failed, unsupported and offline outcomes are failures; only failed offers the same action again", () => {
  for (const [status, retry] of [["failed", true], ["unsupported", false], ["offline", false]]) {
    const read = told(readResult("compact", { status, detail: "The reason." }, "Compaction requested"));
    assert.equal(read.ok, false, status);
    assert.equal(read.why, "The reason.");
    assert.equal(read.retry, retry, status);
  }
  told(readResult("wake", { status: "failed" }, "Wake requested"));
});

test("a finished, queued or already stopped action is a success", () => {
  for (const status of ["succeeded", "requested", "queued", "waking", "not-running", "Interrupted", "PR opened"]) {
    assert.deepEqual(readResult("interrupt", { status, detail: "Done." }, "Stop requested"), { ok: true, text: status + " · Done." });
  }
  assert.deepEqual(readResult("shipped-seen", {}, "Marked seen"), { ok: true, text: "Marked seen" });
});

test("a sent message whose session cannot be woken was still sent", () => {
  for (const status of ["offline", "unsupported", "waking"]) {
    const read = readResult("send", { sent: true, wake: { status, detail: "It waits." } }, "Sent");
    assert.deepEqual(read, { ok: true, text: "Sent · It waits." }, status);
  }
  assert.deepEqual(readResult("send", { sent: true, wake: { status: "online" } }, "Sent"), { ok: true, text: "Sent" });
  assert.deepEqual(readResult("send", { sent: true, quoted: true }, "Sent"), { ok: true, text: "Sent · as plain text quoting the original" });
});

test("Send now on a queued message holds even when its session cannot be woken", () => {
  for (const status of ["offline", "unsupported", "failed"]) {
    assert.deepEqual(readResult("queue", { status, detail: "It waits." }, "Queued"), { ok: true, text: status + " · It waits." });
  }
});

test("a server error keeps its words; a lost connection is said in plain ones", () => {
  const refused = told(readError("interrupt", Object.assign(new Error("The session runner is unavailable"), { status: 503 })));
  assert.equal(refused.why, "The session runner is unavailable");
  assert.equal(refused.retry, true);
  const lost = told(readError("interrupt", new TypeError("Failed to fetch")));
  assert.doesNotMatch(lost.why, /fetch/);
  assert.equal(lost.retry, true);
});

test("an answer that will not change offers no retry", () => {
  for (const status of [400, 403, 404, 409]) assert.equal(told(readError("approve", Object.assign(new Error("No"), { status }))).retry, false, String(status));
  assert.equal(readError("thread", Object.assign(new Error("Slow down"), { status: 429 })).retry, true);
});

test("a message goes out again from its box, and an ending is confirmed again, so neither has a retry", () => {
  for (const path of ["send", "command", "reply", "delete", "end"]) assert.equal(told(readError(path, new TypeError("Failed to fetch"))).retry, false, path);
});

test("the same action on the same thing shares a key, and another thing does not", () => {
  assert.equal(failureKey("send", { target: "claude#a", body: "one" }), failureKey("send", { target: "claude#a", body: "two" }));
  assert.notEqual(failureKey("thread", { op: "pin", thread: "th_1" }), failureKey("thread", { op: "pin", thread: "th_2" }));
  assert.notEqual(failureKey("approve", { id: "1" }), failureKey("approve", { id: "2" }));
  assert.notEqual(failureKey("a2ui", { forwardedProps: { a: 1 } }), failureKey("a2ui", { forwardedProps: { a: 2 } }));
});

test("a start, a landing or a card answer that may have gone through names what to check and offers no retry", () => {
  for (const path of ["handoff", "continue-builder", "recover-builder", "land-reviews", "a2ui", "approve"]) {
    for (const error of [new TypeError("Failed to fetch"), Object.assign(new Error("The session runner is unavailable"), { status: 503 })]) {
      const read = told(readError(path, error));
      assert.equal(read.retry, false, path);
      assert.doesNotMatch(read.next, /retry/i, path);
    }
  }
});

test("a failed stop belongs to its turn: gone once that turn ends, and without a retry while its session is out of view", () => {
  const failed = { ...readError("interrupt", new TypeError("Failed to fetch")), attempt: { payload: { target: "codex#a" }, turnEndAt: 100 } };
  assert.equal(turnFailure(failed, [{ id: "codex#a", turnEndAt: 100 }]), failed);
  assert.equal(turnFailure(failed, [{ id: "codex#a" }]), failed, "history that no longer holds the older stop ends nothing");
  assert.equal(turnFailure(failed, [{ id: "codex#a", turnEndAt: 200 }]), null);
  const away = turnFailure(failed, [{ id: "codex#b", turnEndAt: 200 }]);
  assert.equal(away.retry, false);
  told(away);
  const other = { ...failed, attempt: { payload: { target: "codex#a" } } };
  assert.equal(turnFailure(other, [{ id: "codex#a", turnEndAt: 200 }]), other, "another action is tied to no turn");
});
