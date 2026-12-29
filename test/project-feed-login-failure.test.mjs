// The project chat draws a turn that failed for want of a login as failed, not finished (docs/phone-ui.md "When an
// agent is not logged in"). The rows are the ones the runner publishes for such a turn: the run error, then the stop
// "turn ended · failed" (runner/publish.ts). The decision reuses the check in lib/login-failure.ts, shared with the server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { activityRows, groupSubagents } from "../web/lib/activity-rows.js";
import { completionRows, sessionTurns } from "../web/lib/project-feed.js";

const A = "claude#abc12345";
const row = (id, time, type, extra = {}) => ({ id, time, type, agent: A, ...extra });
const grouped = items => groupSubagents(activityRows(items));
const turnsOf = items => sessionTurns(grouped(items));
// A typed prompt, the CLI's own no-login error and the failed stop, as the runner publishes them.
const failed = [
  row("p1", 100, "prompt", { input: "Fix the flaky\nrunner test" }),
  row("e1", 101, "error", { output: "Not logged in · Please run /login" }),
  row("s1", 102, "stop", { input: "turn ended · failed" }),
];
// The same three rows for another session's address.
const failedAs = agent => failed.map(item => ({ ...item, agent }));

test("a turn that failed for want of a login is a failed row, not a finished one", () => {
  assert.deepEqual(completionRows(turnsOf(failed)), [
    { id: "done:s1", type: "completion", agent: A, time: 102, text: "Not logged in · Please run /login", turns: 1, failed: true },
  ]);
});

test("each CLI's own no-login words mark its session's turn failed", () => {
  const words = [
    ["claude", "Not logged in · Please run /login"],
    ["codex", "Not logged in. Run `codex login` or set CODEX_API_KEY."],
    ["pi", "No API key found for the selected model."],
    ["cursor", "Authentication required"],
    // An ACP agent's CLI falls back to the shared ACP words.
    ["gemini", "not logged in"],
  ];
  for (const [harness, output] of words) {
    const agent = harness + "#def67890";
    const items = [
      { ...row("p1", 100, "prompt", { input: "Fix it" }), agent },
      { ...row("e1", 101, "error", { output }), agent },
      { ...row("s1", 102, "stop", { input: "turn ended · failed" }), agent },
    ];
    const rows = completionRows(turnsOf(items));
    assert.equal(rows.length, 1, harness);
    assert.equal(rows[0].failed, true, harness);
    assert.equal(rows[0].text, output, harness);
  }
});

test("a turn that failed for another reason stays a finished row", () => {
  const items = [
    row("p1", 100, "prompt", { input: "Fix it" }),
    row("e1", 101, "error", { output: "API Error: 500" }),
    row("s1", 102, "stop", { input: "turn ended · failed" }),
  ];
  const rows = completionRows(turnsOf(items));
  assert.equal(rows.length, 1);
  assert.ok(!("failed" in rows[0]));
  assert.equal(rows[0].text, "");
});

test("a login error mid-turn that ends with a reply stays a finished row", () => {
  const items = [
    row("p1", 100, "prompt", { input: "Fix it" }),
    row("e1", 101, "error", { output: "Not logged in · Please run /login" }),
    row("t1", 102, "text", { output: "Done: fixed." }),
    row("s1", 103, "stop", { input: "turn ended" }),
  ];
  const rows = completionRows(turnsOf(items));
  assert.equal(rows.length, 1);
  assert.ok(!("failed" in rows[0]));
  assert.equal(rows[0].text, "Done: fixed.");
});

test("a tool's own error row is not the run's login failure", () => {
  // The error carries the tool and a callId with no call in the window; the run's stop still says failed.
  const items = [
    row("p1", 100, "prompt", { input: "Run it" }),
    row("e1", 101, "error", { tool: "Bash", callId: "k9", output: "Not logged in · Please run /login" }),
    row("s1", 102, "stop", { input: "turn ended · failed" }),
  ];
  const rows = completionRows(turnsOf(items));
  assert.equal(rows.length, 1);
  assert.ok(!("failed" in rows[0]));
});

test("a failed row never merges with the finished rows beside it", () => {
  const items = [
    row("p1", 100, "prompt", { input: "one" }), row("t1", 101, "text", { output: "First." }), row("s1", 102, "stop", { input: "turn ended" }),
    ...failedAs(A).map((item, i) => ({ ...item, id: "x" + i, time: 103 + i })),
    row("p2", 106, "prompt", { input: "two" }), row("t2", 107, "text", { output: "Second." }), row("s2", 108, "stop", { input: "turn ended" }),
  ];
  assert.deepEqual(completionRows(turnsOf(items)).map(item => [Boolean(item.failed), item.text]), [
    [false, "First."],
    [true, "Not logged in · Please run /login"],
    [false, "Second."],
  ]);
});

test("a failed row keeps the session's address and the turn's time", () => {
  const B = "codex#def67890";
  const rows = completionRows(turnsOf(failedAs(B)));
  assert.equal(rows[0].agent, B);
  assert.equal(rows[0].time, 102);
});
