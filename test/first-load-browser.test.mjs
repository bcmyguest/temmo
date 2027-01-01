// Opening the app: the first requests leave before the console's script is here, and a screen's own script loads apart.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
// Text only these scripts hold: the chat's message list, and the console around every screen.
const CHAT = "ThreadPrimitive.Messages", CONSOLE = "Projects and threads", PANEL = "Thread panel";

/** A page that notes each script's text and each API request; `quiet` false keeps it from fetching parts ahead of need. */
async function start(t, { quiet = false, hold, threads } = {}) {
  const fixture = await phoneFixture({ threads });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  // The browser goes first, so no script is still being fetched when the server stops.
  t.after(async () => { await page.unrouteAll({ behavior: "ignoreErrors" }); await browser.close(); await fixture.close(); });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  if (!quiet) await page.addInitScript(() => { window.requestIdleCallback = () => 0; });
  const scripts = [], asked = [], held = [];
  page.on("request", request => { const { pathname, search } = new URL(request.url()); if (pathname.startsWith("/api/")) asked.push(pathname + search); });
  await page.route("**/_next/static/**/*.js", async route => {
    const response = await route.fetch(), body = await response.text();
    scripts.push(body);
    if (hold && body.includes(hold)) await new Promise(done => held.push(done));
    await route.fulfill({ response, body });
  });
  const until = async (check, what) => { for (let tries = 0; !check(); tries++) { assert.ok(tries < 400, what); await page.waitForTimeout(25); } };
  const count = path => asked.filter(url => url.startsWith(path)).length;
  return { page, fixture, scripts, asked, held, until, count };
}

test("the account and the screen's stream are asked for once each, before the console's script is here", browserTest, async t => {
  const { page, fixture, held, until, count } = await start(t, { hold: CONSOLE });
  await page.goto(`${fixture.url}/#project=${fixture.project}`, { waitUntil: "commit" });
  await until(() => held.length && count("/api/events") && count("/api/auth/me"), "both requests leave while the console's script is held");
  held.forEach(release => release());
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.deepEqual([count("/api/auth/me"), count("/api/events")], [1, 1]);
});

test("a screen changed before the console is here opens its own stream", browserTest, async t => {
  const { page, fixture, asked, held, until, count } = await start(t, { hold: CONSOLE });
  await page.goto(`${fixture.url}/#project=${fixture.project}`, { waitUntil: "commit" });
  await until(() => held.length && count("/api/events"), "the first stream is asked for");
  await page.evaluate(() => { location.hash = "project=decision-second"; });
  held.forEach(release => release());
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await page.getByText("decision-second").first().waitFor();
  assert.match(asked.filter(url => url.startsWith("/api/events")).at(-1), /decision-second/);
});

test("a session's open tab asks for its script before the console is here", browserTest, async t => {
  const { page, fixture, scripts, held, until } = await start(t, { hold: CONSOLE });
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(fixture.address)}&tab=diff`, { waitUntil: "commit" });
  await until(() => held.length && scripts.some(text => text.includes(PANEL)), "the panel's script is asked for while the console's is held");
  held.forEach(release => release());
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
});

test("a thread's saved watches are asked for once, before the console is here", browserTest, async t => {
  const { page, fixture, held, until, count } = await start(t, { hold: CONSOLE, threads: 3 });
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=thread&thread=th_00000000000000a1`, { waitUntil: "commit" });
  await until(() => held.length && count("/api/thread-watch"), "the watches are asked for while the console's script is held");
  held.forEach(release => release());
  await page.locator("[data-watch]").waitFor();
  assert.equal(count("/api/thread-watch"), 1);
});

test("Home loads no chat script until the page is quiet", browserTest, async t => {
  const { page, fixture, scripts } = await start(t);
  await page.goto(fixture.url);
  await page.getByText("decision-second").first().waitFor();
  assert.equal(scripts.filter(text => text.includes(CHAT) || text.includes(PANEL)).length, 0);
  const later = await start(t, { quiet: true });
  await later.page.goto(later.fixture.url);
  await later.until(() => later.scripts.some(text => text.includes(CHAT)), "the chat's script comes once the page is quiet");
});

test("History asks for the chat below its map at once, not once the page is quiet", browserTest, async t => {
  const { page, fixture } = await start(t);
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=compactions`);
  await page.getByRole("region", { name: "History" }).waitFor();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor({ timeout: 10_000 });
});

test("a screen whose script does not load says so, and Reload brings it", browserTest, async t => {
  const { page, fixture } = await start(t);
  await page.goto(fixture.url);
  await page.getByText("decision-second").first().waitFor();
  await page.unrouteAll({ behavior: "wait" });
  await page.route("**/_next/static/**/*.js", route => route.abort());
  await page.evaluate(() => { location.hash = "level=settings"; });
  await page.getByText("This part of the app did not load.").waitFor();
  await page.unrouteAll({ behavior: "wait" });
  await page.getByRole("button", { name: "Reload" }).click();
  await page.getByRole("region", { name: "Phone alerts" }).waitFor();
});
