import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig, receiptsTopic } from "../lib/config.ts";
import { readInbox, sendMessage } from "../lib/messaging.ts";
import { readReceipts, receiptMessages, seenBy } from "../lib/receipts.ts";
import { listeningAgents } from "../lib/project-chat.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const receiptEvent = (cfg, ids, ts = "2026-01-01T00:00:00.000Z") => receiptMessages(cfg, ids, ts).map((message) => ({ message }));

test("seenBy counts distinct readers of a message", () => {
  const alice = { peer: "alice", session: "0123456789abcdef" };
  const bob = { peer: "bob", session: "fedcba9876543210" };
  const events = [...receiptEvent(alice, ["m1"]), ...receiptEvent(bob, ["m1", "m2"])];
  const reads = readReceipts(events);
  assert.deepEqual(seenBy(reads, "m1"), ["alice#0123456789abcdef", "bob#fedcba9876543210"]);
  assert.equal(seenBy(reads, "m1").length, 2);
  assert.deepEqual(seenBy(reads, "m2"), ["bob#fedcba9876543210"]);
  assert.deepEqual(seenBy(reads, "unknown"), []);
});

test("seenBy counts the same session once, however many receipts it sends", () => {
  const alice = { peer: "alice", session: "0123456789abcdef" };
  const events = [...receiptEvent(alice, ["m1"]), ...receiptEvent(alice, ["m1"]), ...receiptEvent(alice, ["m1"], "2026-01-01T00:00:05.000Z")];
  assert.equal(seenBy(readReceipts(events), "m1").length, 1);
});

test("a peek publishes no receipt; a claim does, and seenBy counts it", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice" });
  const alice = loadConfig(env);
  await sendMessage(loadConfig(peerEnv(fake, { peer: "bob" })), "alice", "hello");
  const id = fake.state.publishes.find((p) => p.topic !== receiptsTopic("demo")).id;

  const peeked = await readInbox(alice, { peek: true });
  assert.equal(peeked.length, 1);
  const afterPeek = fake.state.publishes.filter((p) => p.topic === receiptsTopic("demo"));
  assert.equal(afterPeek.length, 0);
  assert.equal(seenBy(readReceipts(afterPeek.map((p) => ({ message: p.message }))), id).length, 0);

  const claimed = await readInbox(alice);
  assert.equal(claimed.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const published = fake.state.publishes.filter((p) => p.topic === receiptsTopic("demo"));
  const reads = readReceipts(published.map((p) => ({ message: p.message })));
  assert.deepEqual(seenBy(reads, id), ["alice"]);
  assert.equal(parseWireEnvelope(published[0].message).kind, "receipt");
});

test("listeningAgents lists online registered sessions, sorted by address, without offline or peer-only rows", () => {
  const agents = [
    { id: "bob#fedcba9876543210", peer: "bob", session: "fedcba9876543210", online: true, registered: true, identityName: "Bob" },
    { id: "alice#0123456789abcdef", peer: "alice", session: "0123456789abcdef", online: true, registered: true, name: "Alice" },
    { id: "carol#0000000000000003", peer: "carol", session: "0000000000000003", online: false, registered: true },
    { id: "dave#0000000000000004", peer: "dave", session: "0000000000000004", online: true, registered: false },
    { id: "eve", peer: "eve", online: true, registered: true },
  ];
  assert.deepEqual(listeningAgents(agents), ["alice#0123456789abcdef", "bob#fedcba9876543210"]);
  assert.deepEqual(listeningAgents([]), []);
});
