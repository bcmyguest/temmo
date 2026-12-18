import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, receiptsTopic } from "../lib/config.ts";
import { parseWireEnvelope } from "../lib/agui.ts";
import { publishStatus, readInbox, sendMessage } from "../lib/messaging.ts";
import { readReceipts, receiptMessages, sendReceipts, settleReceipts } from "../lib/receipts.ts";
import { runCli } from "../lib/cli.ts";
import { createUi } from "../web/server/ui.ts";
import { listeningAgents, seenBy } from "../web/lib/listening.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8796";
const A = "0123456789abcdef";
const B = "fedcba9876543210";
const receipts = (fake) => fake.state.publishes.filter((p) => p.topic === receiptsTopic("demo")).map((p) => parseWireEnvelope(p.message));
const quiet = () => ({ write() {} });

// Polls a check until it returns a value or the deadline passes (no fixed sleep).
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    assert.ok(Date.now() < end, "timed out: " + what);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("seenBy lists each reader once: a session that reads twice counts once", () => {
  const ids = ["m00000001"];
  const messages = [
    ...receiptMessages({ peer: "alice", session: A }, ids, "2026-01-01T00:00:00.000Z"),
    ...receiptMessages({ peer: "alice", session: A }, ids, "2026-01-01T00:00:01.000Z"),
    ...receiptMessages({ peer: "bob", session: B }, ids, "2026-01-01T00:00:02.000Z"),
  ];
  const reads = readReceipts(messages.map((message) => ({ message })));
  assert.deepEqual(seenBy(reads, ids[0]), [`alice#${A}`, `bob#${B}`]);
  assert.deepEqual(seenBy(reads, "m-unknown"), []);
});

test("listeningAgents lists online sessions once and skips offline and session-less rows", () => {
  const agents = [
    { id: `claude#${A}`, peer: "claude", session: A, online: true },
    { id: `claude#${A}`, peer: "claude", session: A, online: true },
    { id: `codex#${B}`, peer: "codex", session: B, online: false },
    { id: "cursor", peer: "cursor", online: true },
  ];
  assert.deepEqual(listeningAgents(agents).map((agent) => agent.id), [`claude#${A}`]);
});

test("inbox --peek publishes no read receipt; a plain inbox publishes one for what it read", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice" });
  await sendMessage(loadConfig(peerEnv(fake, { peer: "bob" })), "alice", "seen me");
  const id = fake.state.publishes[0].id;
  assert.equal(await runCli(["inbox", "--peek"], { env, stdout: quiet(), stderr: quiet() }), 0);
  await settleReceipts();
  assert.equal(receipts(fake).length, 0);
  assert.equal(await runCli(["inbox"], { env, stdout: quiet(), stderr: quiet() }), 0);
  await settleReceipts();
  assert.deepEqual(receipts(fake).map((r) => r.ids), [[id]]);
});

test("the UI lists every session that read a project-chat message, once per session", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const peer = (name, session) => ({ ...loadConfig(peerEnv(fake, { peer: name })), session });
  const bob = peer("bob", "0000000000000001");
  const carol = peer("carol", "0000000000000003");
  await publishStatus(bob, { event: "start", harness: "codex" });
  await publishStatus(carol, { event: "start", harness: "claude" });
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "alice" })) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const post = (body) => ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: "all", body }),
  }), "send");
  // A fresh stream's first state event carries the message's current readers.
  const seen = (body) => until(async () => {
    const { value } = await sse(ui.events(new Request(`${base}/api/events`, { signal: ctrl.signal }))).next();
    return value.data.messages.find((m) => m.body === body);
  }, "seenBy of " + body);
  const readers = async (body, expected) => until(async () => {
    const m = await seen(body);
    return m && JSON.stringify(m.seenBy) === JSON.stringify(expected) ? m : null;
  }, body + " seen by " + expected.join(","));

  assert.equal((await post("@bob @carol everyone")).status, 201);
  assert.deepEqual((await seen("@bob @carol everyone")).seenBy, []);

  // A peek leaves the message unread and publishes no receipt, so carol is not a reader yet.
  await readInbox(carol, { peek: true });
  await settleReceipts();
  assert.deepEqual((await seen("@bob @carol everyone")).seenBy, []);

  await readInbox(bob);
  await readers("@bob @carol everyone", [`bob#${bob.session}`]);
  await readInbox(carol);
  await readers("@bob @carol everyone", [`bob#${bob.session}`, `carol#${carol.session}`]);

  // Bob's hook delivers the same message again: still one reader for bob.
  const [id] = fake.state.publishes.filter((p) => p.topic !== receiptsTopic("demo")).slice(-1).map((p) => p.id);
  sendReceipts(bob, [id]);
  await settleReceipts();
  assert.equal((await post("@bob second")).status, 201);
  await readInbox(bob);
  await readers("@bob second", [`bob#${bob.session}`]);
  await readers("@bob @carol everyone", [`bob#${bob.session}`, `carol#${carol.session}`]);
});
