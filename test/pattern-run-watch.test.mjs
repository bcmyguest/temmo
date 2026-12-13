import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";

const runFor = (handoffs) => ({
  id: "runwatch1", pattern: "fix-and-review", status: "running", task: "watch", active: "implementer", startedAt: 1,
  definition: {
    roles: [{ id: "lead", harness: "claude" }, { id: "implementer", harness: "claude" }],
    handoffs: [{ from: "lead", to: "implementer", on: "scope", required: false }],
  },
  sessions: {}, live: [], handoffs,
});

test("a run file written after the UI starts reaches the open stream in the next snapshot", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "alice" }));
  const dir = join(cfg.stateDir, "runner", "pattern-runs", cfg.project);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "runwatch1.json");
  writeFileSync(file, JSON.stringify(runFor([])));

  const ui = createUi({ cfg });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const stream = sse(ui.events(new Request(`${base}/api/events`, { signal: ctrl.signal })), ctrl.signal);
  const runOf = (data) => data.runs?.find(run => run.id === "runwatch1");

  // One pass over the stream: the first state shows the run as written, the next one shows the handoff written after it.
  const deadline = setTimeout(() => ctrl.abort(), 10_000);
  t.after(() => clearTimeout(deadline));
  let written = false;
  let seen;
  for await (const { event, data } of stream) {
    if (event !== "state") continue;
    const run = runOf(data);
    if (!written && run?.handoffs.length === 0) {
      written = true;
      // The UI's own start-up pushes flush within the PUSH_DELAY; a push after the write could come from the timer, not the watcher.
      await new Promise(resolve => setTimeout(resolve, 1000));
      writeFileSync(file, JSON.stringify(runFor([{ seq: 1, from: "lead", to: "implementer", on: "scope", at: 2 }])));
    } else if (written && run?.handoffs.length === 1) {
      seen = run;
      break;
    }
  }
  assert.equal(seen?.handoffs[0].on, "scope");
});
