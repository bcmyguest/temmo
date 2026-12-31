// The answer store: one answer per request, honest words, and a state check before a request opens again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerTarget, createAnswers, itemKey, standing } from "../web/lib/answers.ts";

const ID = "abcdef123456";
const approval = { id: ID, tool: "Bash" };
const target = (path, payload) => answerTarget(path, { project: "demo", ...payload }, id => id === ID ? approval : undefined);
const allow = target("approve", { id: ID, decision: "allow" });
const deny = target("approve", { id: ID, decision: "deny" });
const open = { open: true };
const failWith = (status, message = "Messaging service unavailable") => async () => { throw Object.assign(new Error(message), status ? { status } : {}); };
const hang = () => new Promise(() => {});
const tries = over => ({ post: async () => ({ status: "sent" }), check: async () => open, refusal: () => null, ...over });

test("the first answer locks its request, in the same tick, against a second tap and another choice", async () => {
  const store = createAnswers();
  const sent = [];
  const post = name => async () => { sent.push(name); return {}; };
  const first = store.send(allow, tries({ post: post("allow") }));
  assert.equal(store.get(ID).word, "Allowing…");
  assert.equal(store.send(allow, tries({ post: post("again") })), null);
  assert.equal(store.send(deny, tries({ post: post("deny") })), null);
  assert.equal((await first).ok, true);
  assert.equal(store.send(deny, tries({ post: post("late") })), null);
  assert.deepEqual(sent, ["allow"]);
  assert.equal(store.get(ID).text, "Allowed once");
});

test("nothing says Allowed before the server took the answer", async () => {
  const store = createAnswers();
  const answered = Promise.withResolvers();
  const going = store.send(allow, tries({ post: () => answered.promise }));
  assert.deepEqual([store.get(ID).phase, store.get(ID).text], ["sending", ""]);
  answered.resolve({});
  await going;
  assert.equal(store.get(ID).phase, "accepted");
});

test("a server error opens the request again with its reason, and the next try is sent", async () => {
  const store = createAnswers();
  await store.send(allow, tries({ post: failWith(503) }));
  assert.deepEqual([store.get(ID).phase, store.get(ID).text], ["failed", "Not sent: Messaging service unavailable. Try again."]);
  assert.equal((await store.send(deny, tries())).ok, true);
  assert.equal(store.get(ID).text, "Denied");
});

test("a request answered elsewhere closes with that answer and takes no other try", async () => {
  const store = createAnswers();
  const check = async () => standing({ decisions: [], messages: [{ kind: "Approval", approval: { id: ID, state: "sent", decision: "deny" } }] }, allow);
  await store.send(allow, tries({ post: failWith(409, "Already answered or expired."), check }));
  assert.deepEqual([store.get(ID).phase, store.get(ID).text], ["closed", "Already answered: denied"]);
  assert.equal(store.send(allow, tries()), null);
});

test("a 409 closes the request even when its state cannot be read", async () => {
  const store = createAnswers({ checkMs: 20 });
  await store.send(allow, tries({ post: failWith(409, "Already answered or expired."), check: hang }));
  assert.equal(store.get(ID).phase, "closed");
});

test("a timeout asks for the request's state before the choices come back", async () => {
  const seen = [];
  const store = createAnswers({ sendMs: 20 });
  await store.send(allow, tries({ post: signal => { signal.addEventListener("abort", () => seen.push("aborted")); return hang(); }, check: async () => { seen.push("asked " + store.get(ID).phase); return open; } }));
  assert.deepEqual(seen, ["aborted", "asked sending"]);
  assert.equal(store.get(ID).phase, "failed");
  const lost = createAnswers({ sendMs: 20 });
  const arrived = async () => standing({ decisions: [], messages: [{ approval: { id: ID, state: "allowed", decision: "allow" } }] }, allow);
  assert.equal((await lost.send(allow, tries({ post: hang, check: arrived }))).ok, true);
  assert.equal(lost.get(ID).text, "Allowed once");
});

test("an unconfirmed answer says so, and the next tap asks before it sends", async () => {
  const store = createAnswers({ sendMs: 20, checkMs: 20 });
  await store.send(allow, tries({ post: hang, check: hang }));
  assert.equal(store.get(ID).text, "Not sent: no answer from Temmo, so it is not confirmed. Try again.");
  let posts = 0;
  await store.send(deny, tries({ post: async () => { posts++; return {}; }, check: async () => ({ open: false, mine: false, text: "Already answered: allowed" }) }));
  assert.equal(posts, 0);
  assert.equal(store.get(ID).text, "Already answered: allowed");
});

test("a task's next question has its own key, so an old answer neither locks nor answers it", () => {
  const item = at => ({ kind: "TaskQuestion", project: "demo", taskRow: { id: "m1", question: { at } } });
  const answer = target("decide", { id: "m1", answer: "Merge", asked: 5 });
  assert.equal(answer.key, itemKey(item(5)));
  assert.notEqual(answer.key, itemKey(item(6)));
  const now = standing({ decisions: [], taskDecisions: [item(6)], tasks: { tasks: [{ id: "m1", question: { at: 6 } }] } }, answer);
  assert.equal(now.open, false);
  assert.equal(now.mine, false);
});

test("a run past its time, and one the state no longer lists, are closed", () => {
  const id = "a".repeat(24);
  const run = target("a2ui", { forwardedProps: { a2uiAction: { userAction: { surfaceId: "run-" + id, name: "run", context: { id, sha256: "b".repeat(64) } } } } });
  assert.equal(run.word, "Starting…");
  const at = (status, expiresAt = 2_000) => standing({ decisions: [], runRequests: [{ id, status, expiresAt }] }, run, 1_000);
  assert.deepEqual([at("pending").open, at("pending", 500).open, at("running").mine, at("rejected").mine], [true, false, true, false]);
  assert.equal(standing({ decisions: [] }, run).open, false);
});

test("actions that answer nothing have no target, and a state without its lists is no state", () => {
  assert.equal(target("send", { target: "all", body: "Hi" }), null);
  assert.equal(target("pattern", { advanceRun: "r1", advanceEvent: "done" }), null);
  assert.throws(() => standing({}, allow));
});
