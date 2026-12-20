// The factory switch used to live only on the sidebar's Home project rows, and a phone hides the sidebar. This proves
// the project's own screen carries the control at phone width and that flipping it posts the factory action.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

test("the project screen carries the factory switch at phone width, and it posts the change", browserTest, async (t) => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const posts = [];
  page.on("request", request => { if (request.url().includes("/api/factory")) posts.push(JSON.parse(request.postData() || "{}")); });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  const factory = page.getByRole("switch", { name: "Factory in " + fixture.project });
  await factory.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await factory.isChecked(), false, "the fixture starts with the factory off");
  await factory.click();
  await page.getByRole("status").filter({ hasText: "Factory on" }).waitFor({ state: "visible", timeout: 10_000 });
  assert.deepEqual(posts.at(-1), { project: fixture.project, on: true });
  // The switch reads the project's server state, so it flips once the snapshot carrying the new marker arrives.
  const deadline = Date.now() + 15_000;
  while (!(await factory.isChecked())) {
    if (Date.now() > deadline) throw new Error("the factory switch never showed the on state it posted");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
});
