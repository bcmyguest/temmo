import assert from "node:assert/strict";
import { test } from "node:test";
import { notice } from "../web/server/push.ts";

const base = { project: "demo", id: "a1b2c3d4e5f6", sender: "claude#00000000000000aa", harness: "claude", tool: "Bash", important: true };
const ALLOW_DENY = [{ action: "allow", title: "Allow once" }, { action: "deny", title: "Deny" }];

test("a permission approval that fits the body gets Allow once and Deny", () => {
  const n = notice({ ...base, kind: "approval", text: "npm test -- cart", decide: true });
  assert.deepEqual(n.actions, ALLOW_DENY);
  assert.equal(n.body, "npm test -- cart");
});

test("a command at the body limit still fits whole", () => {
  const text = "x".repeat(200);
  assert.deepEqual(notice({ ...base, kind: "approval", text, decide: true }).actions, ALLOW_DENY);
});

test("a command over the body limit gets no actions", () => {
  const text = "git push " + "x".repeat(400);
  const n = notice({ ...base, kind: "approval", text, decide: true });
  assert.deepEqual(n.actions, []);
  assert.ok(n.body.endsWith("…"), "the body is cut");
});

test("a command that is only long after whitespace is squeezed, then judged", () => {
  const text = "ls" + " ".repeat(500) + "-la";
  assert.deepEqual(notice({ ...base, kind: "approval", text, decide: true }).actions, ALLOW_DENY);
});

test("choices, questions, terminal prompts and create-PR requests get no actions", () => {
  for (const kind of ["choice", "question", "terminal", "message"]) {
    assert.deepEqual(notice({ ...base, kind, text: "Which?", decide: true }).actions, [], kind);
  }
});

test("an approval without the decide flag gets no actions", () => {
  assert.deepEqual(notice({ ...base, kind: "approval", text: "ls" }).actions, []);
});
