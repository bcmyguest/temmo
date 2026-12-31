// While a change is being saved, "Saving…" and the choice just made read clearly in the light theme.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

/** An element's text size, how far it is faded, and whether it has the page's main text colour; runs in the page. */
function look(node) {
  let shown = 1;
  for (let at = node; at; at = at.parentElement) shown *= Number(getComputedStyle(at).opacity);
  return { size: parseFloat(getComputedStyle(node).fontSize), shown, main: getComputedStyle(node).color === getComputedStyle(document.body).color };
}

for (const width of [360, 1280]) test(`a save under way is readable in the light theme at ${width}px`, browserTest, async t => {
  const fixture = await phoneFixture();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(async () => { await browser.close(); await fixture.close(); });
  const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: "light", reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.route("**/api/alerts", () => {});
  await page.route("**/api/previews", route => route.request().method() === "PUT" ? undefined : route.fulfill({ json: { previews: false, tailnet: true } }));
  await page.goto(fixture.url + "/#level=settings");
  const setting = page.getByRole("region", { name: "Dev server previews" });
  await setting.getByRole("switch").click();
  const note = setting.getByText("Saving…");
  await note.waitFor();
  assert.deepEqual(await note.evaluate(look), { size: 14, shown: 1, main: true });
  const choice = page.getByRole("region", { name: "Phone alerts" }).getByRole("radio", { name: "Questions only" });
  await choice.click();
  const line = page.locator('[role="status"]').filter({ hasText: /^Saving…$/ }).last();
  await line.waitFor();
  assert.deepEqual(await line.evaluate(look), { size: 14, shown: 1, main: true });
  assert.equal((await choice.evaluate(look)).shown, 1, "the choice just made is not faded");
});
