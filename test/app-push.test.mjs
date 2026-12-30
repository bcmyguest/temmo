// The page's side of the Android app's push channel (web/lib/app-push.js), against a fake channel and server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appChannel, connectAppPush } from "../web/lib/app-push.js";

const SUBSCRIPTION = { endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } };

function setup({ answers = {}, fail = "", answerMs } = {}) {
  const listeners = new Set(), sent = [], calls = [], states = [], opened = [];
  const say = data => { for (const listener of listeners) listener({ data: typeof data === "string" ? data : JSON.stringify(data) }); };
  const channel = {
    postMessage(text) {
      const message = JSON.parse(text);
      sent.push(message);
      if (answers[message.type]) queueMicrotask(() => say({ type: "push", ...answers[message.type] }));
    },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
  };
  const call = async (method, path, body) => {
    calls.push([method, path, body]);
    if (fail === method + " " + path) throw new Error("server said no");
    return path === "key" ? { publicKey: "K" } : {};
  };
  const push = connectAppPush(channel, { call, onState: state => states.push(state), onOpen: hash => opened.push(hash), answerMs });
  return { push, say, sent, calls, states, opened, listeners };
}

test("a browser has no app channel", () => {
  assert.equal(appChannel({}), null);
  const temmoApp = { postMessage() {} };
  assert.equal(appChannel({ temmoApp }), temmoApp);
});

test("turning on sends the server's key and stores the subscription before the bell says on", async () => {
  const t = setup({ answers: { "push-on": { state: "on", subscription: SUBSCRIPTION } } });
  assert.equal(await t.push.enable(), "on");
  assert.deepEqual(t.sent, [{ type: "push-on", publicKey: "K" }]);
  assert.deepEqual(t.calls.at(-1), ["POST", "subscribe", { subscription: SUBSCRIPTION }]);
  assert.deepEqual(t.states, ["on"]);
});

test("a server that refuses the subscription leaves the bell off", async () => {
  const t = setup({ answers: { "push-on": { state: "on", subscription: SUBSCRIPTION } }, fail: "POST subscribe" });
  await assert.rejects(t.push.enable(), /server said no/);
  assert.deepEqual(t.states, ["off"]);
  await assert.rejects(t.push.test(), /not subscribed/);
});

test("each page load gives the server the subscription again, and test and off name its endpoint", async () => {
  const t = setup({ answers: { "push-state": { state: "on", subscription: SUBSCRIPTION }, "push-off": { state: "off" } } });
  assert.equal(await t.push.load(), "on");
  await t.push.test();
  assert.deepEqual(t.calls.at(-1), ["POST", "test", { endpoint: SUBSCRIPTION.endpoint }]);
  assert.equal(await t.push.disable(), "off");
  assert.deepEqual(t.calls.at(-1), ["DELETE", "subscribe", { endpoint: SUBSCRIPTION.endpoint }]);
});

test("a server that cannot give its key still lets the app report its state", async () => {
  const t = setup({ answers: { "push-state": { state: "blocked" } }, fail: "GET key" });
  assert.equal(await t.push.load(), "blocked");
  assert.deepEqual(t.sent, [{ type: "push-state", publicKey: "" }]);
});

test("a subscription the app renews by itself reaches the server", async () => {
  const t = setup();
  t.say({ type: "push", state: "on", subscription: { ...SUBSCRIPTION, endpoint: "https://push.example/2" } });
  await Promise.resolve();
  assert.equal(t.calls[0][2].subscription.endpoint, "https://push.example/2");
});

test("a tapped notification opens its thread; other messages do nothing", () => {
  const t = setup();
  t.say({ type: "open", path: "/#project=a&session=b" });
  for (const other of ["", "x", "null", { type: "open" }, { type: "open", path: "/" }, { type: "else" }]) t.say(other);
  assert.deepEqual(t.opened, ["#project=a&session=b"]);
  assert.deepEqual(t.states, []);
});

test("an app that never answers fails the request, and close stops listening", async () => {
  const t = setup({ answerMs: 5 });
  await assert.rejects(t.push.enable(), /no answer/);
  t.push.close();
  assert.equal(t.listeners.size, 0);
});
