import assert from "node:assert/strict";
import { test } from "node:test";
import { receiptsTopic } from "../lib/config.ts";
import { readInbox, sendMessage } from "../lib/messaging.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { readReceipts, seenBy } from "../lib/receipts.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const receiptEvent = (from, session, ids) => ({
  message: JSON.stringify({ v: 1, kind: "receipt", from, ...(session ? { session } : {}), ids, state: "read", ts: "2026-01-01T00:00:00.000Z" }),
});

test("seenBy lists each reader of a message once, however many reads it sent", () => {
  const s = sessionLabel("s-1");
  const reads = readReceipts([
    receiptEvent("alice", s, ["m00000001"]),
    receiptEvent("alice", s, ["m00000001"]),
    receiptEvent("bob", undefined, ["m00000001", "m00000002"]),
  ]);
  assert.deepEqual(seenBy(reads, "m00000001"), [`alice#${s}`, "bob"]);
  assert.deepEqual(seenBy(reads, "m00000002"), ["bob"]);
  assert.deepEqual(seenBy(reads, "m00000009"), []);
});

test("a peek does not count as seen: it publishes no receipt", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice" });
  await sendMessage(loadConfig(peerEnv(fake, { peer: "bob" })), "alice", "peeked");
  const id = fake.state.publishes[0].id;
  const cfg = loadConfig(env);
  const peeked = await readInbox(cfg, { peek: true, strict: true });
  assert.deepEqual(peeked.map((m) => m.id), [id]);
  assert.equal(fake.state.publishes.filter((p) => p.topic === receiptsTopic("demo")).length, 0);
  const read = await readInbox(cfg, { strict: true });
  assert.deepEqual(read.map((m) => m.id), [id]);
  assert.equal(fake.state.publishes.filter((p) => p.topic === receiptsTopic("demo")).length, 1);
});
