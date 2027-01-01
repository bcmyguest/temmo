// What the browser shows for a change before the server has answered (web/app/use-expected.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_AWAY, explainMode } from "../lib/mode-record.ts";
import { afkAfter } from "../web/lib/afk-state.ts";

const NOW = 1_800_000_000_000, MINUTE = 60_000;

// The state the UI server sends for a record (web/server/ui.ts).
function shown(record) {
  const { mode, why } = explainMode(record, NOW);
  const { mode: policy, scope, idle } = record.away ?? DEFAULT_AWAY;
  return { mode: mode.mode, scope: mode.scope, afk: { why, away: { mode: policy, idle, ...(scope ? { scope } : {}) }, ...(record.prompt ? { promptAt: record.prompt } : {}) } };
}

const auto = { mode: "auto", scope: "all", idle: 5, ts: 1 };
for (const [name, record] of Object.entries({
  "no prompt was seen": { mode: "quiet", ts: 1 },
  "the operator typed a minute ago": { mode: "on", ts: 1, prompt: NOW - MINUTE },
  "the operator has been idle": { mode: "off", ts: 1, prompt: NOW - 11 * MINUTE },
  "an away setting is saved": { mode: "off", ts: 1, prompt: NOW - 6 * MINUTE, away: auto },
})) test(`clearing the held mode shows what the server will resolve when ${name}`, () => {
  const { mode, afkScope: scope, afk } = afkAfter(shown(record), { clear: true }, NOW);
  assert.deepEqual({ mode, scope, afk }, shown({ ...record, clear: true }));
});

test("a new away setting takes effect at once only while the operator is away", () => {
  for (const minutes of [1, 6]) {
    const record = { mode: "off", ts: 1, clear: true, prompt: NOW - minutes * MINUTE, away: { mode: "on", idle: 5, ts: 1 } };
    const { mode, afkScope: scope, afk } = afkAfter(shown(record), { away: { mode: "auto", scope: "all", idle: 5 } }, NOW);
    assert.deepEqual({ mode, scope, afk }, shown({ ...record, away: auto }));
  }
});
