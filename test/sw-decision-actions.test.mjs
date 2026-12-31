import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "public", "sw.js");
const ORIGIN = "https://ui.example.test";

// Runs sw.js in a fresh context: its listeners are captured, its fetch is a stub endpoint, its notifications and windows are recorded.
function loadWorker({ reply }) {
  closes = 0;
  const listeners = {};
  const shown = [];
  const opened = [];
  const posts = [];
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async url => { opened.push(url); } },
    location: new URL(ORIGIN + "/"),
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
  };
  const fetch = async (url, init) => {
    posts.push({ url, redirect: init.redirect, signal: init.signal, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    return reply(posts.length);
  };
  vm.runInNewContext(readFileSync(worker, "utf8"), { self, fetch, URL, Map, JSON, Object, Array, String, Boolean, Promise, Error, AbortSignal, console });
  // Each event hands its promise to waitUntil; the test awaits exactly that work.
  const dispatch = async (type, event) => {
    const pending = [];
    await listeners[type]({ ...event, waitUntil: p => pending.push(p) });
    await Promise.all(pending);
  };
  return { dispatch, shown, opened, posts, closed: () => closes };
}

const PUSHED = {
  title: "Approve Bash · claude#00000000000000aa", body: "npm test -- cart", tag: "a1b2c3d4e5f6", important: true, kind: "approval",
  project: "demo", session: "claude#00000000000000aa", url: "/#project=demo&level=session",
  actions: [{ action: "allow", title: "Allow once" }, { action: "deny", title: "Deny" }],
};
const pushEvent = payload => ({ data: { json: () => payload, text: () => JSON.stringify(payload) } });
let closes = 0;
const tapAction = action => ({ action, notification: { tag: PUSHED.tag, data: { url: PUSHED.url, project: PUSHED.project, session: PUSHED.session }, close() { closes += 1; } } });
const tapBody = () => ({ action: "", notification: { tag: PUSHED.tag, data: { url: PUSHED.url }, close() {} } });
const ok = () => ({ ok: true, status: 201 });

test("a push with actions shows Allow once and Deny on the notification", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("push", pushEvent(PUSHED));
  assert.equal(w.shown.length, 1);
  assert.deepEqual(w.shown[0].options.actions, PUSHED.actions);
  assert.equal(w.shown[0].options.tag, PUSHED.tag);
  assert.equal(w.shown[0].options.data.url, PUSHED.url);
});

test("a push without actions shows none", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("push", pushEvent({ ...PUSHED, actions: [] }));
  assert.equal(w.shown[0].options.actions.length, 0);
});

test("Allow once posts the card's one-time decision to the same route and replaces the notification with Allowed", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("notificationclick", tapAction("allow"));
  assert.equal(w.posts.length, 1);
  assert.equal(w.posts[0].url, "/api/approve");
  assert.equal(w.posts[0].method, "POST");
  assert.equal(w.posts[0].headers["Content-Type"], "application/json");
  assert.deepEqual(w.posts[0].body, { project: "demo", id: PUSHED.tag, decision: "allow" });
  assert.match(w.shown[0].title, /^Sending… · /);
  assert.equal(w.shown[0].options.actions.length, 0, "the buttons go at the first tap");
  assert.equal(w.closed(), 0, "a late close would remove the answer");
  assert.equal(w.shown.at(-1).title, "Allowed · claude#00000000000000aa");
  assert.equal(w.shown.at(-1).options.tag, PUSHED.tag);
  assert.equal(w.shown.at(-1).options.actions.length, 0);
  assert.equal(w.shown.at(-1).options.data.url, PUSHED.url, "a tap on the result still opens the thread");
  assert.deepEqual(w.opened, [], "a button does not open a window");
});

test("Deny posts deny and says Denied", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("notificationclick", tapAction("deny"));
  assert.deepEqual(w.posts[0].body, { project: "demo", id: PUSHED.tag, decision: "deny" });
  assert.match(w.shown.at(-1).title, /^Denied · /);
});

test("an answer already given or expired says so, and keeps the thread link", async () => {
  const w = loadWorker({ reply: () => ({ ok: false, status: 409 }) });
  await w.dispatch("notificationclick", tapAction("allow"));
  assert.match(w.shown.at(-1).title, /^Already answered or expired · /);
  assert.equal(w.shown.at(-1).options.data.url, PUSHED.url);
});

test("a refused answer says so", async () => {
  const w = loadWorker({ reply: () => ({ ok: false, status: 403 }) });
  await w.dispatch("notificationclick", tapAction("deny"));
  assert.match(w.shown.at(-1).title, /^Refused · /);
});

test("a network failure says Not sent and keeps the thread link", async () => {
  const w = loadWorker({ reply: () => { throw new TypeError("offline"); } });
  await w.dispatch("notificationclick", tapAction("allow"));
  assert.match(w.shown.at(-1).title, /^Not sent · /);
  assert.equal(w.shown.at(-1).options.data.url, PUSHED.url);
});

test("an answer follows no redirect and gives up on a hung server", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("notificationclick", tapAction("allow"));
  assert.equal(w.posts[0].redirect, "error", "a sign-in page's 200 is no answer");
  assert.ok(w.posts[0].signal instanceof AbortSignal);
});

test("an unknown action sends nothing and shows nothing", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("notificationclick", tapAction("always"));
  await w.dispatch("notificationclick", tapAction("constructor"));
  assert.equal(w.posts.length, 0);
  assert.equal(w.shown.length, 0);
});

test("a tap on the body opens the thread and sends nothing", async () => {
  const w = loadWorker({ reply: ok });
  await w.dispatch("notificationclick", tapBody());
  assert.equal(w.posts.length, 0);
  assert.equal(w.opened.length, 1);
});
