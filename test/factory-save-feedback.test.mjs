// Saving the factory says "Saved" where the operator looks, and outlasts a Temmo restart instead of showing "HTTP 502".
// TEMMO_SHOT_DIR=<dir> also writes each state at 390 px.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { askServer } from "../web/lib/ask-server.ts";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const MIN = 60_000;
const PLAN = { timeZone: "America/Toronto", window: null, runsPerDay: 12 };
const status = state => ({ state, ticks: true, starts: state !== "off", held: false, runs: { inFlight: 0, cap: 1 }, lanes: 3,
  today: { runs: 0, ceiling: 12, resetsAt: Date.now() + 60 * MIN }, plan: PLAN, timeZone: PLAN.timeZone, tick: { at: Date.now() + 5 * MIN, everyMs: 10 * MIN } });
const HOME = { needsYou: [], board: [], started: true, ready: 2, upNext: [{ id: "u1", title: "Back closes the open menu" }], landedToday: [], landedWeek: 3 };
const LIMITS = { limits: { factoryRuns: 1, teamRuns: 4, lanes: 3, starts: {} }, set: [], problems: [] };
const GONE = { status: 502, contentType: "text/html", body: "<h1>Bad Gateway</h1>" };

/** The Factory page of an Off factory; answer(route, n) fulfils the nth write. */
async function open(t, answer) {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  assert.ok(fixture.stateDir.startsWith(tmpdir() + sep), "the state folder is scratch");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const writes = [];
  await page.route("**/api/factory-status?**", route => route.fulfill({ json: { factory: status("off") } }));
  await page.route("**/api/factory-home?**", route => route.fulfill({ json: HOME }));
  await page.route("**/api/concurrency", route => route.fulfill({ json: LIMITS }));
  await page.route("**/api/factory", route => { writes.push(route.request().postDataJSON()); return answer(route, writes.length); });
  await page.goto(`${fixture.url}/#project=${encodeURIComponent(fixture.project)}&level=factory`);
  await page.getByRole("heading", { name: "Factory is off" }).waitFor();
  const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, name + "-390.png"), animations: "disabled" }); } };
  return { page, writes, shot, project: fixture.project };
}
const works = state => route => route.fulfill({ json: { factory: status(state) } });
const bareCode = page => page.getByText(/HTTP \d|\b50[234]\b/).count();

test("only an unanswered request is repeated, and only when the caller allows it", async () => {
  const replies = (...list) => { const sent = []; return { sent, request: async url => { sent.push(url); const next = list[Math.min(sent.length, list.length) - 1]; if (!next) throw new TypeError("no connection"); return new Response(...next); } }; };
  const html = ["<h1>Bad Gateway</h1>", { status: 502 }], fine = ['{"a":1}', { status: 200 }];
  let waits = 0;
  const quick = { waiting: () => { waits++; }, waitMs: 200, retryMs: 1 };
  const back = replies(html, null, fine);
  assert.deepEqual(await askServer("/x", {}, { ...quick, request: back.request }), { ok: true, body: { a: 1 } });
  assert.deepEqual([back.sent.length, waits], [3, 2]);
  const own = replies(['{"error":"The session runner is unavailable"}', { status: 503 }], fine);
  assert.deepEqual(await askServer("/x", {}, { ...quick, request: own.request }), { ok: false, error: "The session runner is unavailable" });
  assert.equal(own.sent.length, 1, "Temmo's own refusal is not repeated");
  const once = replies(html, fine);
  assert.deepEqual(await askServer("/x", {}, { request: once.request }), { ok: false, error: "Temmo is not answering. Try again in a moment." });
  assert.equal(once.sent.length, 1);
});

test("Start outlasts two 502 answers, says that Temmo is restarting, then says Saved", browserTest, async t => {
  const { page, writes, shot } = await open(t, (route, n) => n < 3 ? route.fulfill(GONE) : works("running")(route));
  await page.getByRole("button", { name: "Start" }).tap();
  await page.getByRole("button", { name: "Temmo is restarting…" }).waitFor();
  assert.equal(await bareCode(page), 0);
  await shot("page-restarting");
  await page.getByRole("heading", { name: "Factory is on" }).waitFor();
  await page.getByRole("status").getByText("Saved", { exact: true }).waitFor();
  assert.deepEqual(writes.map(({ state }) => state), ["running", "running", "running"]);
  await shot("page-saved");
});

test("a server that stays away puts Start back and says in words that nothing was saved", browserTest, async t => {
  const { page, shot } = await open(t, route => route.fulfill(GONE));
  await page.getByRole("button", { name: "Start" }).tap();
  await page.getByRole("button", { name: "Temmo is restarting…" }).waitFor();
  await page.getByRole("alert").getByText("Not saved: Temmo is not answering. Try again in a moment.").waitFor({ timeout: 40_000 });
  assert.equal(await page.getByRole("button", { name: "Start" }).isEnabled(), true);
  assert.equal(await bareCode(page), 0);
  await shot("page-not-saved");
});

test("the sheet says Saved beside its button until a field changes, and a toast says it once the sheet is closed", browserTest, async t => {
  let release;
  const { page, shot, project } = await open(t, async (route, n) => { if (n === 2) await new Promise(resolve => { release = resolve; }); return works("off")(route); });
  await page.getByRole("button", { name: `Factory settings for ${project}` }).tap();
  const sheet = page.getByRole("dialog"), save = sheet.getByRole("button", { name: "Save limits" });
  await sheet.getByRole("button", { name: "Increase factory runs per day" }).tap();
  await save.tap();
  const saved = sheet.getByRole("status").getByText("Saved", { exact: true });
  await saved.waitFor();
  const [line, button] = [await saved.boundingBox(), await save.boundingBox()];
  assert.ok(Math.abs(line.y + line.height / 2 - button.y - button.height / 2) < 24, "Saved stands beside the button");
  await shot("sheet-saved");
  await sheet.getByRole("button", { name: "Increase factory runs per day" }).tap();
  await saved.waitFor({ state: "detached" });
  const sent = page.waitForRequest("**/api/factory");
  await save.tap();
  await sent;
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  release();
  await page.getByText(`Factory in ${project}: saved`).waitFor();
  await shot("sheet-closed-saved");
});
