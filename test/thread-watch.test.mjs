import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFileSync, statSync } from "node:fs";
import { checkWatches, readWatches, setWatch, verdictOf, watchFile } from "../web/server/thread-watch.ts";
import { threadNotice } from "../web/server/push.ts";
import { tempDir } from "./helpers/tmp.mjs";

const T = "th_0123456789abcdef";
const NOW = 1_800_000_000_000;
const idle = (id, extra = {}) => ({ id, online: true, runningJobs: 0, ...extra });
const busy = id => idle(id, { runningJobs: 1 });
const failed = id => ({ id, online: false, offlineReason: "the process exited" });
const waiting = (id, pendingId = "aaaaaaaaaaa1") => idle(id, { pending: [{ id: pendingId, kind: "Approval", blocking: true }] });
const tmp = () => tempDir({ after }, "temmo-watch-");

// A stub of the UI state: one thread holding the given sessions, read fresh on every check.
function world(sessions, threadTitle = "Speed up search") {
  const agents = sessions;
  return { threads: [{ id: T, title: threadTitle, sessions: sessions.map(s => s.id) }], agents };
}

function harness({ sessions, sentAt = () => 0 }) {
  const dir = tmp();
  const file = watchFile(dir);
  const sends = [];
  const state = { snapshot: world(sessions) };
  const run = () => checkWatches({
    file, now: NOW, sentAt,
    snapshotOf: async () => state.snapshot,
    notify: async (key, project, row, verdict) => { sends.push({ key, project, title: row.title, word: verdict.word }); },
  });
  return { file, sends, state, run };
}

test("busy then idle sends one push and clears the request", async () => {
  const h = harness({ sessions: [busy("claude#a")] });
  setWatch(h.file, "demo", T, true, NOW);
  assert.deepEqual(await h.run(), []);
  assert.equal(h.sends.length, 0);
  h.state.snapshot = world([idle("claude#a")]);
  assert.deepEqual(await h.run(), ["demo:" + T]);
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].word, "Finished");
  assert.deepEqual(readWatches(h.file), {}, "one request, one notification");
  assert.deepEqual(await h.run(), []);
  assert.equal(h.sends.length, 1);
});

test("a helper still running delays the push until it ends", async () => {
  const h = harness({ sessions: [idle("claude#lead"), busy("claude#helper")] });
  setWatch(h.file, "demo", T, true, NOW);
  await h.run();
  assert.equal(h.sends.length, 0);
  h.state.snapshot = world([idle("claude#lead"), idle("claude#helper")]);
  await h.run();
  assert.equal(h.sends.length, 1);
});

test("a session that holds for AFK keeps the thread open", async () => {
  assert.equal(verdictOf([idle("claude#a", { afkHold: true })], NOW), null);
});

test("a thread with no sessions is not settled yet", () => {
  assert.equal(verdictOf([], NOW), null);
});

test("a failed session says Failed", async () => {
  const h = harness({ sessions: [busy("claude#a")] });
  setWatch(h.file, "demo", T, true, NOW);
  h.state.snapshot = world([failed("claude#a")]);
  await h.run();
  assert.equal(h.sends[0].word, "Failed");
});

test("a session that waits on the operator says Asks you a question", async () => {
  const h = harness({ sessions: [busy("claude#a")] });
  setWatch(h.file, "demo", T, true, NOW);
  h.state.snapshot = world([waiting("claude#a")]);
  await h.run();
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].word, "Asks you a question");
});

test("a question whose own push already went out sends nothing and clears the request", async () => {
  const h = harness({ sessions: [busy("claude#a")], sentAt: key => key === "demo:aaaaaaaaaaa1" ? NOW : 0 });
  setWatch(h.file, "demo", T, true, NOW);
  h.state.snapshot = world([waiting("claude#a")]);
  assert.deepEqual(await h.run(), ["demo:" + T]);
  assert.equal(h.sends.length, 0);
  assert.deepEqual(readWatches(h.file), {});
});

test("a question that pushed before the request does not silence the watch", async () => {
  const h = harness({ sessions: [busy("claude#a")], sentAt: () => NOW - 1 });
  setWatch(h.file, "demo", T, true, NOW);
  h.state.snapshot = world([waiting("claude#a")]);
  await h.run();
  assert.equal(h.sends.length, 1);
});

test("a question that pushed long before the thread stopped does not silence the watch", async () => {
  const h = harness({ sessions: [busy("claude#a")], sentAt: () => NOW });
  setWatch(h.file, "demo", T, true, NOW);
  h.state.snapshot = world([{ ...waiting("claude#a"), lastActivityAt: NOW + 10 * 60_000 }]);
  await h.run();
  assert.equal(h.sends.length, 1);
});

test("a cancel made while the state is read sends nothing, and a new request stays", async () => {
  const h = harness({ sessions: [idle("claude#a")] });
  const during = change => checkWatches({ file: h.file, now: NOW, sentAt: () => 0, notify: async () => { h.sends.push(1); }, snapshotOf: async () => { change(); return h.state.snapshot; } });
  setWatch(h.file, "demo", T, true, NOW);
  assert.deepEqual(await during(() => setWatch(h.file, "demo", T, false, NOW)), []);
  setWatch(h.file, "demo", T, true, NOW);
  assert.deepEqual(await during(() => { setWatch(h.file, "demo", T, false, NOW); setWatch(h.file, "demo", T, true, NOW + 5); }), []);
  assert.equal(h.sends.length, 0);
  assert.equal(readWatches(h.file).demo[T].requestedAt, NOW + 5);
});

test("a watch on a thread the project no longer lists ends after a week, without a push", async () => {
  const h = harness({ sessions: [] });
  setWatch(h.file, "demo", T, true, NOW - 6 * 24 * 3600_000);
  await h.run();
  assert.equal(Object.keys(readWatches(h.file)).length, 1);
  setWatch(h.file, "demo", T, false, NOW);
  setWatch(h.file, "demo", T, true, NOW - 8 * 24 * 3600_000);
  await h.run();
  assert.deepEqual(readWatches(h.file), {});
  assert.equal(h.sends.length, 0);
});

test("the watch survives a restart: a new process reads the same file and sends", async () => {
  const h = harness({ sessions: [busy("claude#a")] });
  setWatch(h.file, "demo", T, true, NOW);
  assert.deepEqual(readWatches(h.file), { demo: { [T]: { requestedAt: NOW } } });
  // A fresh run reads the file again, as after a restart.
  h.state.snapshot = world([idle("claude#a")]);
  await checkWatches({ file: h.file, now: NOW, sentAt: () => 0, snapshotOf: async () => h.state.snapshot, notify: async (k, p, r, v) => { h.sends.push({ k, v }); } });
  assert.equal(h.sends.length, 1);
});

test("asking twice stores one request with its first time", () => {
  const file = watchFile(tmp());
  setWatch(file, "demo", T, true, NOW);
  setWatch(file, "demo", T, true, NOW + 5000);
  assert.deepEqual(readWatches(file), { demo: { [T]: { requestedAt: NOW } } });
});

test("cancel removes the request and nothing is sent", async () => {
  const h = harness({ sessions: [busy("claude#a")] });
  setWatch(h.file, "demo", T, true, NOW);
  assert.equal(setWatch(h.file, "demo", T, false, NOW), false);
  h.state.snapshot = world([idle("claude#a")]);
  await h.run();
  assert.equal(h.sends.length, 0);
  assert.deepEqual(readWatches(h.file), {});
});

test("the watch file is 0600 and an unreadable one holds nothing", () => {
  const file = watchFile(tmp());
  setWatch(file, "demo", T, true, NOW);
  assert.ok(readFileSync(file, "utf8").includes(T));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readWatches(watchFile(tmp())), {});
});

test("the push text is the thread title and the word", () => {
  const n = threadNotice({ project: "demo", thread: T, title: "Speed up search", word: "Finished" });
  assert.equal(n.title, "Speed up search · Finished");
  assert.equal(n.url, `/#project=demo&level=thread&thread=${T}`);
  assert.deepEqual(n.actions, []);
});
