// A first load that is only slow is not a failure: the light may turn yellow, but the page says "no connection" only once an attempt failed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { DOWN_MS, GRACE_MS, createConnection } from "../web/lib/connection.ts";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const HELD_MS = 3_000;
const WORDING = /No connection|nothing (is )?saved/;

test("a yellow light says whether an attempt failed or only has no answer yet", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
  const connection = createConnection();
  connection.asked();
  t.mock.timers.tick(GRACE_MS);
  assert.equal(connection.snapshot().light, "yellow");
  assert.equal(connection.snapshot().unanswered, true);
  connection.lost();
  assert.equal(connection.snapshot().light, "yellow");
  assert.equal(connection.snapshot().unanswered, undefined, "the attempt failed");
  connection.asked();
  assert.equal(connection.snapshot().unanswered, undefined, "the next attempt does not take that back");
  connection.up();
  connection.asked();
  t.mock.timers.tick(GRACE_MS);
  assert.equal(connection.snapshot().unanswered, true, "after a good connection it starts again");
  t.mock.timers.tick(DOWN_MS);
  assert.equal(connection.snapshot().light, "red", "no answer at all still turns red");
});

// A fresh page whose stream requests go to answer(route); said() holds every connection wording the page ever showed.
async function open(t, answer) {
  const fixture = await phoneFixture({ threads: 3, peers: "claude,codex" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await page.addInitScript(source => {
    window.said = [];
    const wording = new RegExp(source);
    new MutationObserver(() => { const text = document.querySelector("main")?.innerText || ""; if (wording.test(text)) window.said.push(text); })
      .observe(document, { childList: true, subtree: true, characterData: true });
  }, WORDING.source);
  await page.route("**/api/events?*", answer);
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
  return { page, said: () => page.evaluate(() => window.said) };
}
const loading = page => page.locator("main").getByText("Loading project chat…");
const chat = page => page.locator('[role="log"]').first().getByText("Use the new layout");

test("a first answer held back 3 s shows the loading line and no connection wording", browserTest, async t => {
  const { page, said } = await open(t, route => { setTimeout(() => route.continue().catch(() => {}), HELD_MS); });
  await page.locator('[data-connection="yellow"]').waitFor();
  assert.ok(await loading(page).isVisible());
  await chat(page).waitFor();
  assert.deepEqual(await said(), []);
});

test("a first load past 5 s says that it is taking longer than usual", browserTest, async t => {
  const held = [];
  const { page, said } = await open(t, route => { held.push(route); });
  await page.getByText("This is taking longer than usual.").waitFor();
  assert.ok(await loading(page).isVisible());
  assert.deepEqual(await said(), []);
  await page.unroute("**/api/events?*");
  for (const route of held) await route.continue().catch(() => {});
  await chat(page).waitFor();
});

test("a first load whose attempt fails says that there is no connection, and recovers", browserTest, async t => {
  const { page } = await open(t, route => route.abort("connectionrefused"));
  await page.getByText("No connection yet, and nothing saved to show here.").waitFor();
  assert.equal(await loading(page).count(), 0);
  await page.unroute("**/api/events?*");
  await chat(page).waitFor();
  assert.equal(await page.getByText(WORDING).count(), 0);
});
