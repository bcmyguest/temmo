// Tasks and Pull requests draw nothing from the fields view=board omits, and Teams gets the full stream after them.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const RUN = "mxboardrunaaa";
const NOTE = "the note only the run view draws";
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

// Puts a recording getter where each omitted field was, so a page that reads one names it in window.omittedReads.
function recordOmittedReads() {
  window.omittedReads = [];
  window.boardFrames = 0;
  const parse = JSON.parse;
  const watch = (row, kind, field) => {
    if (!(field in row)) Object.defineProperty(row, field, { enumerable: false, get() { window.omittedReads.push(kind + "." + field); return undefined; } });
  };
  JSON.parse = function (text, reviver) {
    const value = parse(text, reviver);
    const state = value?.type === "STATE_SNAPSHOT" ? value.snapshot : null;
    if (!state || state.runs?.some(run => run.handoffs)) return value;
    window.boardFrames++;
    for (const run of state.runs || []) for (const field of ["handoffs", "definition"]) watch(run, "run", field);
    for (const pattern of state.patterns || []) for (const field of ["dot", "handoffs"]) watch(pattern, "pattern", field);
    if (!state.templates?.length) { delete state.templates; watch(state, "state", "templates"); }
    return value;
  };
}

test("Tasks and Pull requests read no omitted field, and Teams opened after each shows the run's handoffs", browserTest, async t => {
  const fixture = await phoneFixture({ peers: "claude", threads: true });
  t.after(() => fixture.close());
  const runs = join(fixture.stateDir, "runner", "pattern-runs", fixture.project);
  mkdirSync(runs, { recursive: true });
  writeState(join(runs, RUN + ".json"), { id: RUN, pattern: "fix-and-review", status: "running", task: "Trim the board stream", active: "implementer", startedAt: Date.now() - 60_000, sessions: {}, live: [],
    definition: { roles: [{ id: "lead", harness: "claude" }, { id: "implementer", harness: "claude" }], handoffs: [{ from: "lead", to: "implementer", on: "scope", required: false }] },
    handoffs: [{ seq: 1, from: "lead", to: "implementer", on: "scope", at: Date.now() - 30_000, note: NOTE }] });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const streams = [], errors = [];
  page.on("request", request => { if (request.url().includes("/api/events")) streams.push(new URL(request.url()).searchParams.get("view")); });
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(recordOmittedReads);
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=tasks`);
  const go = hash => page.evaluate(value => { location.hash = value; }, hash);
  const reads = () => page.evaluate(() => ({ frames: window.boardFrames, reads: [...new Set(window.omittedReads)] }));

  for (const [level, shown] of [["tasks", page.locator("main").getByText("Mobile layout").first()], ["pull-requests", page.locator("main").getByText(/pull request/i).first()]]) {
    await go(`project=${fixture.project}&level=${level}`);
    // The fixture's one open task is in the Agenda's Backlog, which starts closed.
    if (level === "tasks") await page.getByRole("button", { name: /^Backlog/ }).click();
    await shown.waitFor();
    await page.waitForFunction(() => window.boardFrames > 0);
    assert.equal(streams.at(-1), "board", level);
    const seen = await reads();
    assert.ok(seen.frames > 0, "a board frame was watched");
    assert.deepEqual(seen.reads, [], level);

    await go(`project=${fixture.project}&level=patterns&run=${RUN}`);
    await page.getByText(NOTE).waitFor();
    assert.equal(streams.at(-1), null, "Teams reads the plain stream");
  }
  assert.deepEqual(errors, []);
});
