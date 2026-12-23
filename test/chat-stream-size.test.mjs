import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const NOTE = "a handoff note no chat draws";

async function uiWithRun(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "alice" }));
  const dir = join(cfg.stateDir, "runner", "pattern-runs", cfg.project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sizerun1.json"), JSON.stringify({
    id: "sizerun1", pattern: "fix-and-review", status: "running", task: "size", active: "implementer", startedAt: 1,
    definition: { roles: [{ id: "lead", harness: "claude" }, { id: "implementer", harness: "claude" }], handoffs: [{ from: "lead", to: "implementer", on: "scope", required: false }] },
    sessions: {}, live: [], handoffs: [{ seq: 1, from: "lead", to: "implementer", on: "scope", at: 2, note: NOTE }],
  }));
  const ui = createUi({ cfg });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  return query => ui.events(new Request(`${base}/api/events?${query}`, { signal: ctrl.signal }));
}

test("chat views list runs without their handoff log; the Patterns stream keeps it", async t => {
  const open = await uiWithRun(t);
  const runOf = async query => (await firstUpdate(open(query), "state")).runs.find(run => run.id === "sizerun1");
  const chat = await runOf("project=demo&view=activity");
  assert.equal(chat.status, "running");
  assert.equal(chat.task, "size");
  assert.equal("handoffs" in chat, false);
  assert.equal("definition" in chat, false);
  const patterns = await runOf("project=demo");
  assert.equal(patterns.handoffs[0].note, NOTE);
  assert.equal(patterns.definition.roles.length, 2);
});

test("open chat and Patterns streams keep their own run shape on the same project", async t => {
  const open = await uiWithRun(t);
  const [chat, patterns] = await Promise.all([firstUpdate(open("project=demo&view=activity"), "state"), firstUpdate(open("project=demo"), "state")]);
  assert.equal(chat.runs[0].handoffs, undefined);
  assert.equal(patterns.runs[0].handoffs.length, 1);
});

test("a page that reads AG-UI frames gets the snapshot once; an older tab still gets the legacy copy first", async t => {
  const open = await uiWithRun(t);
  const first = async query => {
    const reader = open(query).body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes('"STATE_SNAPSHOT"') || !text.endsWith("\n\n")) text += (await reader.read()).value;
    await reader.cancel();
    return text;
  };
  const current = await first("frames=agui&project=demo&view=activity");
  assert.doesNotMatch(current, /^event: state/m);
  assert.equal(current.match(/"STATE_SNAPSHOT"/g).length, 1);
  assert.match(await first("project=demo&view=activity"), /^event: state\ndata: /);
});
