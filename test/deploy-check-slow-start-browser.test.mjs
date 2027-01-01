// The check after a deploy finds Decisions on a slow start, when Next.js puts the first address back after the check changed it.
import { test } from "node:test";
import { chromium } from "playwright-core";
import { checkOperatorWorkflow, phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

test("the deploy check opens Decisions on a page that starts slowly", browserTest, async t => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // Six times slower, as on a machine still busy with the deploy.
  await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.goto(fixture.url, { waitUntil: "domcontentloaded" });
  await checkOperatorWorkflow(page);
});
