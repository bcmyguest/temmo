// Every operator action that posts to the bus survives a lost connection and a bus restart, and lands once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalMessage } from "../lib/approvals.ts";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { encodeEnvelope } from "../lib/agui.ts";
import { broadcastTopic, inboxTopic, loadConfig } from "../lib/config.ts";
import { publish } from "../lib/messaging.ts";
import { createUi } from "../web/server/ui.ts";
import { createResendKeys, RESEND_KEY_HEADER } from "../web/lib/resend-key.ts";
import { peerEnv } from "./helpers/env.mjs";

const base = "http://127.0.0.1:8795";
const QUESTIONS = ["aaaaaaaaaaa1", "aaaaaaaaaaa2", "aaaaaaaaaaa3"];
const APPROVALS = ["bbbbbbbbbbb1", "bbbbbbbbbbb2", "bbbbbbbbbbb3"];
const surface = (name, surfaceId, context) => ({ forwardedProps: { a2uiAction: { userAction: { name, surfaceId, sourceComponentId: "x", timestamp: "2026-12-24T12:00:00Z", context } } } });

async function setup(t, extra = {}) {
  const store = openMemoryStore();
  const state = { drop: "", port: 0 };
  let socket;
  const hooks = {
    onRequest(req) {
      if (req.method === "GET") return;
      socket = req.socket;
      if (state.drop === "before") { state.drop = ""; socket.destroy(); }
    },
    onPublish() { if (state.drop === "after") { state.drop = ""; socket.destroy(); } },
  };
  let bus = createBusServer({ store, hooks });
  const url = await bus.listen();
  state.port = Number(new URL(url).port);
  t.after(() => bus.close());
  const cfg = { ...loadConfig(peerEnv({ url }, { peer: "alice" })), ...extra };
  const topic = broadcastTopic(cfg.project);
  for (const id of QUESTIONS) await publish(cfg, topic, `Question from alice\n\nWhich look?\n\nReply in this topic: reply ${id} YOUR ANSWER`);
  for (const id of APPROVALS) await publish(cfg, topic, approvalMessage(cfg, "claude", { tool: "Bash", summary: "make" }, { id, expiresAt: Date.now() + 60_000 }));
  const ui = createUi({ cfg });
  t.after(() => ui.close());
  const post = async (action, body, key) => {
    const response = await ui.handle(new Request(`${base}/api/${action}`, {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json", ...(key ? { [RESEND_KEY_HEADER]: key } : {}) }, body: JSON.stringify({ project: "demo", ...body }),
    }), action);
    return { status: response.status, body: await response.json() };
  };
  const until = Date.now() + 5000;
  while ((await post("approve", { id: APPROVALS[2], decision: "maybe" })).status !== 400 && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
  const stored = (text) => [topic, inboxTopic(cfg.project, "bob")].flatMap((name) => store.poll(name, "all")).filter((event) => event.message.includes(text)).length;
  const replies = (id) => store.poll(topic, "all").map((event) => event.message).filter((message) => message.startsWith(`reply ${id} `));
  const end = (id, reason) => publish(cfg, topic, encodeEnvelope("approval-end", { from: "alice", id, reason, ts: new Date().toISOString() }, cfg.wire));
  const restart = async (ms) => {
    await bus.close();
    setTimeout(() => { bus = createBusServer({ store, hooks }); bus.listen(state.port); }, ms);
  };
  return { cfg, topic, state, post, stored, replies, end, restart };
}

const ACTIONS = [
  ["send", (i) => ({ target: "all", body: `hello number ${i}` }), (i) => `hello number ${i}`],
  ["reply", (i) => ({ question: QUESTIONS[i], body: "blue" }), (i) => `reply ${QUESTIONS[i]} blue`],
  ["approve", (i) => ({ id: APPROVALS[i], decision: "allow" }), (i) => `reply ${APPROVALS[i]} allow`],
];

for (const [action, body, text] of ACTIONS) {
  test(`${action} goes through once when its connection drops and while the bus restarts`, async (t) => {
    const { state, post, stored, restart } = await setup(t);
    for (const [i, drop] of ["before", "after"].entries()) {
      state.drop = drop;
      assert.equal((await post(action, body(i))).status, 201, `dropped ${drop} it was stored`);
      assert.equal(state.drop, "");
      assert.equal(stored(text(i)), 1);
    }
    await restart(1500);
    assert.equal((await post(action, body(2))).status, 201, "sent while the bus restarts");
    assert.equal(stored(text(2)), 1);
  });
}

const KEY = "a".repeat(36), OTHER = "b".repeat(36);

test("a failed answer tapped again with its key reads as sent and lands once; a second answer is refused", async (t) => {
  // No resend by the server, so the lost connection reaches the operator.
  const { state, post, replies, end } = await setup(t, { resendMs: 0 });
  const [question, unsent] = QUESTIONS, [approval, denied] = APPROVALS;
  const answer = (id, text, key) => post("a2ui", surface("reply", "question-" + id, { question: id, answer: text }), key);
  state.drop = "after";
  assert.equal((await answer(question, "blue", KEY)).status, 502);
  assert.equal((await answer(question, "blue", KEY)).status, 201);
  for (const [text, key] of [["blue", undefined], ["blue", OTHER], ["blue", OTHER], ["red", KEY]]) {
    const second = await answer(question, text, key);
    assert.equal(second.status, 409, `${text} under ${key}`);
    assert.match(second.body.error, /Already answered/);
  }
  assert.deepEqual(replies(question), [`reply ${question} blue`]);
  state.drop = "before";
  assert.equal((await answer(unsent, "blue", KEY)).status, 502);
  assert.equal((await post("reply", { question: unsent, body: "blue" }, KEY)).status, 201);
  assert.deepEqual(replies(unsent), [`reply ${unsent} blue`]);

  const decide = (id, decision, key) => post("approve", { id, decision }, key);
  assert.deepEqual((await Promise.all([decide(approval, "allow", KEY), decide(approval, "allow", KEY)])).map((r) => r.status), [201, 201]);
  await end(approval, "allowed");
  const again = await decide(approval, "allow", KEY);
  assert.deepEqual([again.status, again.body.status], [201, "Allow sent"]);
  assert.equal((await decide(approval, "allow")).status, 409);
  assert.deepEqual(replies(approval), [`reply ${approval} allow`]);

  assert.equal((await decide(denied, "deny", KEY)).status, 201);
  await end(denied, "timeout");
  const deadline = Date.now() + 5000;
  let after;
  do {
    await new Promise((r) => setTimeout(r, 10));
    after = await decide(denied, "deny", KEY);
  } while (after.status !== 409 && Date.now() < deadline);
  assert.equal(after.status, 409, "the agent stopped waiting before it read the answer");
});

test("the page repeats a key only for the same answer with no settled outcome", () => {
  const keys = createResendKeys();
  const tap = (answer, timestamp) => ({ project: "demo", ...surface("reply", "s", { answer }), timestamp });
  const first = keys.keyFor("a2ui", tap("blue", 1));
  assert.match(first, /^[a-f0-9]{36}$/);
  for (const status of [0, 502]) {
    keys.settled("a2ui", tap("blue", 1), status);
    assert.equal(keys.keyFor("a2ui", tap("blue", 2)), first, "the time of the tap is not part of the answer");
  }
  assert.notEqual(keys.keyFor("a2ui", tap("red", 1)), first);
  for (const status of [201, 409]) {
    const before = keys.keyFor("a2ui", tap("blue", 1));
    keys.settled("a2ui", tap("blue", 1), status);
    assert.notEqual(keys.keyFor("a2ui", tap("blue", 1)), before);
  }
  assert.equal(keys.keyFor("send", { body: "hi" }), "");
});

test("an agent's plain allow on a signed card never reads as the operator's signed one", async (t) => {
  const { cfg, topic, post, replies } = await setup(t);
  const id = "ccccccccccc1";
  assert.equal((await post("reply", { question: id, body: "allow" }, KEY)).status, 201);
  await publish(cfg, topic, encodeEnvelope("approval", {
    from: "alice", session: "0123456789abcdef", harness: "claude", id, tool: "Bash", summary: "ls", reason: "tidy",
    signed: { input: { command: "ls" } }, expiresAt: Date.now() + 60_000, ts: new Date().toISOString(),
  }, cfg.wire));
  const deadline = Date.now() + 5000;
  let tap;
  do {
    await new Promise((r) => setTimeout(r, 10));
    tap = await post("approve", { id, decision: "allow" }, KEY);
  } while (tap.status === 404 && Date.now() < deadline);
  assert.equal(tap.status, 409);
  assert.deepEqual(replies(id), [`reply ${id} allow`]);
});
