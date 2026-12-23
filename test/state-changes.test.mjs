// After the first full state a page with rows=1 gets only changed rows; whatever it missed, it never keeps a stale row.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyChanges, indexState, stateChanges } from "../web/lib/state-changes.js";
import { projectUiEvents, subscribeUiEvents } from "../web/lib/ui-events.js";
import { addressOf, payloadFixture } from "./helpers/payload-fixture.mjs";
import { scaled } from "./helpers/time.mjs";

const base = "http://127.0.0.1:8795";
// As the page receives it: the wire text drops undefined fields, which structuredClone keeps.
const copy = value => { const text = JSON.stringify(value); return JSON.parse(text); };
const changesOf = (before, after) => copy(stateChanges(indexState(before), indexState(after), after));
const row = (id, fields = {}) => ({ id, ...fields });

/** One stream of `ui`: every raw frame, and the state a page builds from them. */
function open(t, ui, query, frames = "frames=agui&rows=1") {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const project = projectUiEvents();
  const seen = { raw: [], state: null };
  const response = ui.events(new Request(`${base}/api/events?${frames}&${query}`, { signal: ctrl.signal }));
  (async () => {
    let text = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
        if (!text.startsWith("data: ")) continue;
        const frame = text.slice(6, end);
        seen.raw.push(frame);
        const update = project(frame);
        if (update?.event === "state") seen.state = update.data;
      }
    }
  })().catch(error => { if (!ctrl.signal.aborted) seen.error = error; });
  return seen;
}

async function until(check, what) {
  const end = Date.now() + scaled(20_000);
  for (;;) {
    const value = check();
    if (value) return value;
    assert.ok(Date.now() < end, "timed out waiting for " + what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test("a change carries the changed row alone; the other rows and fields keep their identity", () => {
  const before = { mode: "off", threads: [row("a"), row("b", { title: "old" })], tasks: { seen: 1, tasks: [row("t1"), row("t2")] } };
  const after = { mode: "off", threads: [row("a"), row("b", { title: "new" })], tasks: { seen: 1, tasks: [row("t1", { status: "done" }), row("t2")] } };
  const changes = changesOf(before, after);
  assert.deepEqual(changes, { set: {}, drop: [], rows: { threads: { put: [row("b", { title: "new" })] }, "tasks/tasks": { put: [row("t1", { status: "done" })] } } });
  const next = applyChanges(before, changes);
  assert.deepEqual(next, after);
  assert.equal(next.threads[0], before.threads[0]);
  assert.equal(next.tasks.tasks[1], before.tasks.tasks[1]);
  assert.equal(before.threads[1].title, "old", "the state before is untouched");
});

test("an equal state sends nothing", () => {
  const state = { mode: "off", threads: [row("a")], tasks: { tasks: [] } };
  assert.equal(stateChanges(indexState(state), indexState(copy(state)), state), null);
});

test("rows without an id, or two rows with one id, send their field whole", () => {
  const before = { prs: [{ number: 1 }], agents: [row("x"), row("x", { n: 1 })] };
  const after = { prs: [{ number: 2 }], agents: [row("x"), row("x", { n: 2 })] };
  assert.deepEqual(changesOf(before, after).set, after);
});

test("sessions that share an address in two projects stay two rows", () => {
  const before = { sessions: [row("claude#1", { project: "a", n: 1 }), row("claude#1", { project: "b", n: 1 })] };
  const after = { sessions: [row("claude#1", { project: "a", n: 1 }), row("claude#1", { project: "b", n: 2 })] };
  assert.deepEqual(applyChanges(before, changesOf(before, after)), after);
  assert.equal(changesOf(before, after).rows.sessions.put.length, 1);
});

test("any sequence of added, changed, moved and removed rows and fields rebuilds the exact state", () => {
  let seed = 7;
  const random = n => (seed = (seed * 48271) % 2147483647) % n;
  const list = () => Array.from({ length: random(8) }, () => random(12)).filter((id, at, all) => all.indexOf(id) === at).map(id => row("r" + id, { n: random(3) }));
  const state = () => ({ mode: "m" + random(2), names: ["a", "b"].slice(random(3)), threads: list(), tasks: { seen: random(2), tasks: list(), ...(random(2) ? { error: "e" } : {}) }, ...(random(2) ? { sessions: list(), sessionsPending: true } : {}) });
  let server = state(), page = copy(server);
  for (let step = 0; step < 2000; step++) {
    const next = state();
    const changes = stateChanges(indexState(server), indexState(next), next);
    if (changes) page = applyChanges(page, copy(changes));
    assert.deepEqual(page, next, "step " + step);
    server = next;
  }
});

for (const [name, before, after, whole] of [
  ["tasks goes from null to {}", { tasks: null }, { tasks: {} }, true],
  ["tasks goes from rows to null", { tasks: { tasks: [row("t")] } }, { tasks: null }, true],
  ["tasks becomes an array", { tasks: { tasks: [row("t")] } }, { tasks: [row("t")] }, true],
  ["tasks is an array and a row changes", { tasks: [row("t"), row("u")] }, { tasks: [row("t", { n: 1 }), row("u")] }, false],
  ["a field with / in its name changes", { mode: "off", "tasks/x": 1, tasks: { x: 1 } }, { mode: "off", "tasks/x": 2, tasks: { x: 1 } }, true],
  ["a field with / in its name appears", { tasks: { x: 1 } }, { tasks: { x: 1 }, "tasks/x": 1 }, true],
  ["a nested field with / in its name changes", { tasks: { "a/b": [row("t")] } }, { tasks: { "a/b": [row("u")] } }, false],
]) test(`${name}: the page holds the exact state`, () => {
  const changes = changesOf(before, after);
  assert.equal("state" in changes, whole, "sent whole");
  assert.deepEqual(applyChanges(before, changes), after);
  assert.equal(stateChanges(indexState(after), indexState(copy(after)), after), null, "an equal state sends nothing");
});

test("Home: one renamed session sends one row, a removed one disappears on the same connection", async t => {
  const { ui, writeSession, stateDir } = await payloadFixture(t);
  const page = open(t, ui, "view=home");
  const id = addressOf("second", 5);
  const card = () => page.state?.sessions.find(item => item.id === id);
  await until(() => page.state && !page.state.sessionsPending && card(), "the full list");
  const full = page.raw[0].length;
  const start = page.raw.length;

  writeSession(5, { name: "Renamed" }, "second");
  await until(() => card().name === "Renamed", "the new name");
  const sent = page.raw.slice(start).join("");
  assert.ok(sent.length < full / 20, `${sent.length} of ${full} bytes`);

  const before = page.state.sessions.length;
  rmSync(join(stateDir, "second", "registry", id + ".json"));
  await until(() => !card(), "the row to go");
  assert.equal(page.state.sessions.length, before - 1);
  assert.equal(page.raw.filter(frame => JSON.parse(frame).type === "STATE_SNAPSHOT").length, 1, "one full state on this connection");

  const fresh = open(t, ui, "view=home");
  await until(() => fresh.state && !fresh.state.sessionsPending, "a new connection");
  assert.deepEqual(page.state, fresh.state, "the page holds what a new connection gets");
});

test("a page that does not ask for rows gets full states only", async t => {
  const { ui, writeSession } = await payloadFixture(t);
  const page = open(t, ui, "project=demo&view=board", "frames=agui");
  await until(() => page.state?.agents.length === 171, "the first state");
  writeSession(3, { name: "Renamed" });
  await until(() => page.state.agents.some(agent => agent.name === "Renamed"), "the change");
  assert.deepEqual([...new Set(page.raw.map(frame => JSON.parse(frame).type === "CUSTOM" ? JSON.parse(frame).name : "full"))].filter(name => name.startsWith("temmo.state")), []);
});

test("the keepalive names the newest frame", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { ui, writeSession } = await payloadFixture(t);
  const page = open(t, ui, "project=demo&view=board");
  await until(() => page.state?.agents.length === 171, "the first state");
  writeSession(3, { name: "Renamed" });
  await until(() => page.state.agents.some(agent => agent.name === "Renamed"), "the change");
  t.mock.timers.tick(25_000);
  const last = await until(() => page.raw.map(frame => JSON.parse(frame)).find(frame => frame.name === "temmo.state-frame"), "the frame number");
  assert.ok(last.value.frame > 0);
  assert.equal(page.error, undefined, "a page that missed nothing keeps its connection");
});

test("a missed frame ends the connection at the next change or keepalive, so no stale row stays", async () => {
  const before = { threads: [row("a", { n: 1 }), row("b", { n: 1 })] };
  const second = { threads: [row("a", { n: 2 }), row("b", { n: 1 })] };
  const third = { threads: [row("a", { n: 2 }), row("b", { n: 2 })] };
  const event = body => `data: ${JSON.stringify(body)}\n\n`;
  const full = event({ type: "STATE_SNAPSHOT", snapshot: before });
  const change = (frame, from, to) => event({ type: "CUSTOM", name: "temmo.state-changes", value: { frame, ...changesOf(from, to) } });
  const at = frame => event({ type: "CUSTOM", name: "temmo.state-frame", value: { frame } });
  const read = frames => new Promise(resolve => {
    const states = [];
    subscribeUiEvents(async () => new Response(frames.join(""), { headers: { "Content-Type": "text/event-stream" } }), {
      next: update => states.push(update.data), error: error => resolve({ states, error }), complete: () => resolve({ states }),
    });
  });
  const whole = await read([full, change(1, before, second), at(1), change(2, second, third), at(2)]);
  assert.equal(whole.error, undefined);
  assert.deepEqual(whole.states.at(-1), third);
  for (const [name, frames] of [["next change", [full, change(2, second, third)]], ["next keepalive", [full, at(1)]], ["no full state", [change(1, before, second)]]]) {
    const { states, error } = await read(frames);
    assert.match(error?.message ?? "", /missed/, name);
    assert.ok(states.every(state => state === undefined || state.threads[1].n === 1), name + ": the later change is not applied to the wrong base");
  }
});
