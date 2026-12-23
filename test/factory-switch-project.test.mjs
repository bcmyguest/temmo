// The factory control used to live only on the sidebar's Home project rows, and a phone hides the sidebar. This proves
// the project's own screen carries the control at phone width and that changing it posts the factory action.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

test("the project screen carries the factory control at phone width, and it posts the change", browserTest, async (t) => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const posts = [];
  page.on("request", request => { if (request.method() === "POST" && request.url().includes("/api/factory")) posts.push(JSON.parse(request.postData() || "{}")); });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  const line = page.locator(`[data-factory-line="${fixture.project}"]`);
  await line.waitFor({ state: "visible", timeout: 15_000 });
  assert.match(await line.innerText(), /off/i, "the fixture starts with the factory off");
  await line.click();
  const running = page.getByRole("dialog", { name: "Factory in " + fixture.project }).getByRole("radio", { name: "Running" });
  await running.click();
  // The sheet and the status line read the project's server state, so they change once the server has saved it.
  await page.waitForFunction(id => /running/i.test(document.querySelector(`[data-factory-line="${id}"]`)?.textContent ?? ""), fixture.project, { timeout: 15_000 });
  assert.equal(await running.getAttribute("aria-checked"), "true");
  assert.deepEqual(posts.at(-1), { project: fixture.project, state: "running" });
});
