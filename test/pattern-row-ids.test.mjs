// A rows=1 page must get a pattern or template change as the changed row alone: every pattern and template row carries an id.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { globalTeamsDir } from "../lib/catalog/team-files.ts";
import { projectUiEvents } from "../web/lib/ui-events.js";
import { payloadFixture } from "./helpers/payload-fixture.mjs";
import { scaled } from "./helpers/time.mjs";

const base = "http://127.0.0.1:8795";
const parse = frame => JSON.parse(frame);

/** One rows=1 stream of `ui`: every raw frame, every state-changes value, and the state a page builds from them. */
function open(t, ui, query) {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const project = projectUiEvents();
  const seen = { raw: [], changes: [], state: null };
  const response = ui.events(new Request(`${base}/api/events?frames=agui&rows=1&${query}`, { signal: ctrl.signal }));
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
        const event = parse(frame);
        if (event.type === "CUSTOM" && event.name === "temmo.state-changes") seen.changes.push(event.value);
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

test("pattern and template rows carry ids, and a new pattern arrives as one row instead of the whole field", async t => {
  const { ui, writeSession, stateDir } = await payloadFixture(t);
  const page = open(t, ui, "project=demo");
  await until(() => page.state && page.state.patterns?.length > 0 && page.state.templates?.length > 0, "the first full state");
  assert.ok(page.state.patterns.every(row => typeof row.id === "string" && row.id.length > 0), "every pattern row carries an id");
  assert.ok(page.state.templates.every(row => typeof row.id === "string" && row.id.length > 0), "every template row carries an id");
  assert.equal(page.state.patterns.find(row => row.name === "review")?.id, "review", "a pattern row's id is its name");
  assert.equal(page.state.templates.find(row => row.name === "review")?.id, "review", "a template row's id is its name");

  // A new global team file changes the patterns field between two pushes.
  const home = dirname(stateDir);
  const dir = join(globalTeamsDir({ HOME: home, XDG_CONFIG_HOME: join(home, ".config") }), "pipetest");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "team.dot"), 'digraph "pipetest" {\n  worker [agent="claude", prompt="Do the work."];\n  worker -> done [on="finished", kind="pair", required=true];\n}\n');

  writeSession(5, { name: "Renamed" }, "demo");
  const change = await until(() => page.changes.find(value => value.rows?.patterns || ("patterns" in (value.set ?? {}))), "the pattern change");

  assert.equal(change.set?.patterns, undefined, "the whole patterns field is not resent");
  assert.equal(change.rows?.patterns?.put?.length, 1, "only the new pattern is sent");
  assert.equal(change.rows.patterns.put[0].id, "pipetest");
  assert.equal(change.rows.patterns.put[0].name, "pipetest");
  assert.equal("templates" in (change.set ?? {}), false, "templates did not change, so they are not resent");
  assert.equal(change.rows?.templates, undefined, "templates did not change, so no template row is sent");
  const whole = JSON.stringify(page.state.patterns).length;
  assert.ok(JSON.stringify(change.rows.patterns).length < whole / 2, `the patterns change (${JSON.stringify(change.rows.patterns).length} bytes) stays far below the whole field (${whole} bytes)`);

  const fresh = open(t, ui, "project=demo");
  await until(() => fresh.state && fresh.state.patterns?.length, "a new connection");
  assert.deepEqual(fresh.state.patterns, page.state.patterns, "the page rebuilt the patterns a new connection sees");
  assert.deepEqual(fresh.state.templates, page.state.templates, "the page holds the templates a new connection sees");
});
