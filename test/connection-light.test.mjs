// The connection's light and the reconnect ladder behind it, on a fake clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACK_MS, DOWN_MS, GRACE_MS, createConnection } from "../web/lib/connection.ts";
import { createLink, runStream } from "../web/lib/stream-link.ts";

const START = 1_700_000_000_000;
const FIRST_RETRY_MS = 500;
const RETRY_MS = 3_000;

// A console over a scripted server: each attempt waits until the test answers, drops or refuses it.
function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const connection = createConnection();
  const link = createLink();
  const seen = [];
  connection.subscribe(() => seen.push(connection.snapshot().light));
  const attempts = [];
  const problems = [];
  const firsts = [];
  let refusals = 0;
  let route = "";
  let stream;
  function view(key) {
    stream?.stop();
    route = key;
    stream = runStream({
      key, link, connection, current: () => key === route,
      request: () => new Promise(resolve => { attempts.at(-1).answer = () => resolve({ ok: true }); }),
      subscribe: (request, observer) => {
        attempts.push({ key, observer });
        void request();
        return { unsubscribe() {} };
      },
      onEvent: (update, first) => { if (first) firsts.push(key); },
      onProblem: text => problems.push(text),
      onRefused: () => { refusals++; },
      again: () => view(key),
    });
  }
  const last = () => attempts.at(-1).observer;
  return {
    connection, link, seen, attempts, problems, firsts, view,
    tick: ms => t.mock.timers.tick(ms),
    light: () => connection.snapshot().light,
    state: () => last().next({ event: "state", data: {} }),
    drop: () => last().error(new TypeError("Failed to fetch")),
    refuse: (status, error) => last().error(Object.assign(new Error("HTTP " + status), { status, payload: { error } })),
    problem: text => last().next({ event: "problem", data: { error: text } }),
    answer: async () => { attempts.at(-1).answer(); await Promise.resolve(); await Promise.resolve(); },
    retry: () => { link.retrying = true; view(route); },
    refusals: () => refusals,
    closed: () => stream.closed(),
  };
}

test("a drop that heals under the grace shows nothing", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.drop();
  at.tick(FIRST_RETRY_MS);
  assert.equal(at.attempts.length, 2, "the first retry comes after half a second");
  at.tick(GRACE_MS - FIRST_RETRY_MS - 1);
  at.state();
  at.tick(DOWN_MS * 2);
  assert.deepEqual(at.seen, []);
  assert.deepEqual(at.firsts, ["a", "a"], "each connection's first state is marked");
});

test("a drop that heals later is yellow, then green for a moment, then gone", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.drop();
  at.tick(GRACE_MS);
  assert.deepEqual(at.connection.snapshot(), { light: "yellow", since: START, reason: "" });
  at.state();
  assert.equal(at.light(), "green");
  at.tick(BACK_MS - 1);
  assert.equal(at.light(), "green");
  at.tick(1);
  assert.deepEqual(at.seen, ["yellow", "green", "off"]);
});

test("30 s without a connection is red, the retries go on, and it turns green by itself", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.drop();
  at.tick(FIRST_RETRY_MS);
  for (let spent = FIRST_RETRY_MS; spent + RETRY_MS < DOWN_MS; spent += RETRY_MS) { at.drop(); at.tick(RETRY_MS); }
  assert.equal(at.light(), "yellow");
  at.drop();
  at.tick(RETRY_MS);
  assert.equal(at.light(), "red");
  assert.equal(at.connection.snapshot().since, START, "since the drop, not since red");
  const tried = at.attempts.length;
  at.drop();
  at.tick(RETRY_MS);
  assert.equal(at.attempts.length, tried + 1);
  at.state();
  assert.deepEqual(at.seen, ["yellow", "red", "green"]);
});

test("a first attempt that nothing answers turns yellow, and an answer without a state yet turns nothing", async t => {
  const silent = setup(t);
  silent.view("a");
  silent.tick(GRACE_MS);
  assert.equal(silent.light(), "yellow");
  t.mock.timers.reset();

  const slow = setup(t);
  slow.view("a");
  await slow.answer();
  slow.tick(DOWN_MS * 2);
  assert.deepEqual(slow.seen, [], "a slow page on a working connection is no connection fault");
});

test("a refusal is tried once more, then red with its status and no further attempt", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.refuse(404);
  at.tick(FIRST_RETRY_MS);
  assert.equal(at.attempts.length, 2);
  at.refuse(404);
  assert.equal(at.light(), "red");
  assert.equal(at.connection.snapshot().reason, "HTTP 404");
  at.tick(DOWN_MS);
  assert.equal(at.attempts.length, 2);
  assert.equal(at.closed(), true);
  assert.deepEqual(at.problems, []);
  assert.equal(at.refusals(), 2, "each refusal asks whether the account is signed in");
});

test("a proxy's 502 during a restart is retried like a drop", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.refuse(502);
  at.tick(GRACE_MS);
  assert.equal(at.light(), "yellow");
  assert.equal(at.closed(), false);
  at.state();
  assert.equal(at.light(), "green");
});

test("a problem event, a refusal in words and a signed-out account go to the page, never to the light", t => {
  const at = setup(t);
  at.view("a");
  at.problem("Unknown project nope");
  assert.deepEqual(at.problems, ["Unknown project nope"]);
  at.tick(DOWN_MS);
  assert.deepEqual(at.seen, []);

  at.view("c");
  at.refuse(404, "Unknown project");
  at.tick(FIRST_RETRY_MS);
  at.refuse(404, "Unknown project");
  assert.equal(at.problems.pop(), "Unknown project");

  at.view("b");
  at.refuse(401, "Sign in with GitHub");
  at.tick(FIRST_RETRY_MS);
  at.refuse(401, "Sign in with GitHub");
  assert.deepEqual(at.problems, ["Unknown project nope", "Sign in with GitHub"]);
  at.tick(DOWN_MS);
  assert.ok(!at.seen.includes("red"));
});

test("a manual retry that fails is red at once, and one that works is green", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.drop();
  at.tick(GRACE_MS);
  at.retry();
  assert.equal(at.light(), "yellow", "a retry under way changes nothing yet");
  at.drop();
  assert.equal(at.light(), "red");
  at.tick(FIRST_RETRY_MS);
  at.drop();
  assert.equal(at.light(), "red");
  at.retry();
  at.state();
  assert.deepEqual(at.seen, ["yellow", "red", "green"]);
});

test("a switch of view while yellow keeps the light and its time, and each view keeps its own age", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.tick(5_000);
  at.view("b"); at.state();
  at.tick(5_000);
  at.drop();
  at.tick(GRACE_MS);
  at.view("a");
  assert.deepEqual(at.connection.snapshot(), { light: "yellow", since: START + 10_000, reason: "" });
  assert.equal(at.link.freshAt.get("a"), START + 5_000);
  assert.equal(at.link.freshAt.get("b"), START + 10_000);
  at.tick(DOWN_MS - GRACE_MS);
  assert.equal(at.light(), "red", "the 30 s count from the drop, not from the switch");
  at.state();
  assert.equal(at.light(), "green");
});

test("a hidden page shows nothing new, and the grace starts again when it is seen", t => {
  const at = setup(t);
  at.view("a"); at.state();
  at.link.hiddenAt = Date.now();
  at.connection.pause();
  at.tick(60_000);
  at.drop();
  at.tick(DOWN_MS * 2);
  assert.deepEqual(at.seen, []);
  assert.equal(at.link.freshAt.get("a"), START, "the page is as old as when it was hidden");
  at.connection.resume();
  at.tick(GRACE_MS - 1);
  assert.deepEqual(at.seen, []);
  at.state();
  at.tick(DOWN_MS);
  assert.deepEqual(at.seen, []);
});
