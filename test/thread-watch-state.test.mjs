// The watch switch over a scripted server: what shows between a tap and its save, and in what order saves are sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWatches } from "../web/lib/thread-watch-state.ts";

const P = "demo";
const T = "th_1";
const OTHER = "th_2";

const settled = () => new Promise(resolve => setImmediate(resolve));

// Every read, save and push waits in its list until the test answers it.
function setup() {
  const calls = { read: [], save: [], push: [] };
  const wait = (kind, fields = {}) => new Promise((resolve, reject) => { calls[kind].push({ ...fields, resolve, reject }); });
  const watches = createWatches({ read: () => wait("read"), save: (project, thread, on) => wait("save", { thread, on }), push: () => wait("push") });
  return { calls, watches, on: (thread = T) => watches.has(P, thread) };
}

async function loaded(threads) {
  const fixture = setup();
  const read = fixture.watches.load(P);
  fixture.calls.read[0].resolve(threads);
  await read;
  return fixture;
}

test("a tap shows, and asks for push, before set returns", async () => {
  const { watches, calls, on } = await loaded([]);
  let told = 0;
  watches.subscribe(() => { told++; });
  const done = watches.set(P, T, true);
  assert.equal(on(), true);
  assert.equal(told, 1);
  assert.equal(calls.push.length, 1, "the permission prompt opens from the tap");
  calls.push[0].resolve();
  await settled();
  calls.save[0].resolve(true);
  assert.equal(await done, true);
  assert.equal(on(), true);
});

test("a refusal and a failed save go back to the server's last word", async () => {
  const { watches, calls, on } = await loaded([]);
  const refused = watches.set(P, T, true);
  calls.push[0].reject(new Error("blocked"));
  await assert.rejects(refused, /blocked/);
  assert.equal(on(), false);
  assert.equal(calls.save.length, 0);

  const failed = watches.set(P, T, true);
  calls.push[1].resolve();
  await settled();
  calls.save[0].reject(new Error("disk full"));
  await assert.rejects(failed, /disk full/);
  assert.equal(on(), false);
  calls.read[1].resolve([T]);
  await settled();
  assert.equal(on(), true, "a save whose answer was lost shows once the server says so");
});

test("a failed stop goes back to on", async () => {
  const { watches, calls, on } = await loaded([T]);
  const failed = watches.set(P, T, false);
  assert.equal(on(), false);
  await settled();
  calls.save[0].reject(new Error("offline"));
  await assert.rejects(failed, /offline/);
  assert.equal(on(), true);
});

test("saves of one thread go one at a time, in tap order, and a tap in between is never sent", async () => {
  const { watches, calls, on } = await loaded([]);
  const taps = [watches.set(P, T, true)];
  calls.push[0].resolve();
  await settled();
  taps.push(watches.set(P, T, false), watches.set(P, T, true), watches.set(P, T, false));
  calls.push[1].resolve();
  await settled();
  assert.deepEqual(calls.save.map(save => save.on), [true], "the next save waits for the first");
  calls.save[0].resolve(true);
  await settled();
  assert.equal(on(), false);
  assert.deepEqual(calls.save.map(save => save.on), [true, false]);
  calls.save[1].resolve(false);
  assert.deepEqual(await Promise.all(taps), [false, false, false, true], "only the last tap reports");
  assert.equal(on(), false);
});

test("an older tap's refusal or failure leaves a newer tap alone", async () => {
  const { watches, calls, on } = await loaded([T]);
  const older = watches.set(P, T, true);
  const newer = watches.set(P, T, false);
  calls.push[0].reject(new Error("blocked"));
  assert.equal(await older, false);
  assert.equal(on(), false);
  await settled();
  const newest = watches.set(P, T, true);
  calls.save[0].reject(new Error("offline"));
  assert.equal(await newer, false);
  assert.equal(on(), true);
  calls.push[1].resolve();
  await settled();
  calls.save[1].resolve(true);
  assert.equal(await newest, true);
  assert.equal(on(), true);
});

test("two threads share one push setup and both are saved", async () => {
  const { watches, calls, on } = await loaded([]);
  const both = [watches.set(P, T, true), watches.set(P, OTHER, true)];
  assert.equal(calls.push.length, 1);
  calls.push[0].resolve();
  await settled();
  for (const save of calls.save) save.resolve(true);
  assert.deepEqual(await Promise.all(both), [true, true]);
  assert.ok(on(T) && on(OTHER));
});

test("a read answered during a save changes nothing on screen, and one the save overtook is asked again", async () => {
  const { watches, calls, on } = await loaded([T]);
  const during = watches.load(P);
  const late = watches.load(P);
  const done = watches.set(P, T, false);
  await settled();
  calls.read[1].resolve([T]);
  await during;
  assert.equal(on(), false);
  calls.save[0].resolve(false);
  await done;
  calls.read[2].resolve([T]);
  await settled();
  assert.equal(on(), false, "the stale answer is dropped");
  calls.read[3].resolve([OTHER]);
  await late;
  assert.deepEqual([on(), on(OTHER)], [false, true]);
});
