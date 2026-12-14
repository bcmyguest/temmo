import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { readReceipts } from "../lib/receipts.ts";
import { listeningAgents, seenBy } from "../lib/project-chat.ts";

// A hook or inbox read publishes one receipt naming the reader and the ids it read.
const receipt = (from, ids, session) => ({ message: encodeEnvelope("receipt", { from, ...(session ? { session } : {}), ids, state: "read", ts: "2026-12-14T00:00:00.000Z" }) });

test("a read receipt makes the reader count as having seen the message", () => {
  const reads = readReceipts([receipt("bob", ["m1"], "0123456789abcdef")]);
  assert.deepEqual(seenBy(reads, "m1"), ["bob#0123456789abcdef"]);
  assert.deepEqual(seenBy(reads, "m2"), []);
});

test("the same session reading a message twice counts once", () => {
  const reads = readReceipts([
    receipt("bob", ["m1"], "0123456789abcdef"),
    receipt("bob", ["m1"], "0123456789abcdef"),
    receipt("bob", ["m1", "m2"], "fedcba9876543210"),
  ]);
  assert.deepEqual(seenBy(reads, "m1"), ["bob#0123456789abcdef", "bob#fedcba9876543210"]);
  assert.equal(seenBy(reads, "m1").length, 2);
});

test("a peek publishes no receipt, so it adds no reader", () => {
  // The inbox peek path publishes nothing (messaging.characterization: "readInbox peek ... publishes no receipts").
  const reads = readReceipts([]);
  assert.deepEqual(seenBy(reads, "m1"), []);
});

test("the operator's own receipts and an undefined read map do not count", () => {
  const reads = readReceipts([receipt("operator", ["m1"]), receipt("alice", ["m1"], "0123456789abcdef")]);
  assert.deepEqual(seenBy(reads, "m1", { exclude: ["operator"] }), ["alice#0123456789abcdef"]);
  assert.deepEqual(seenBy(undefined, "m1"), []);
});

test("listening agents are the online sessions, in address order", () => {
  const agents = [
    { id: "claude#b", online: true },
    { id: "codex#a", online: false },
    { id: "claude#a", online: true },
  ];
  assert.deepEqual(listeningAgents(agents), ["claude#a", "claude#b"]);
  assert.deepEqual(listeningAgents([]), []);
});
