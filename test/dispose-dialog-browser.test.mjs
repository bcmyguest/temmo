// Dispose in the browser: a session whose sandbox goes with it asks first, in the app's own dialog (docs/phone-ui.md).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
const SHOTS = process.env.TEMMO_SHOT_DIR || "";
const confirm = { title: "End this session and remove it?", button: "End and remove",
  text: "Temmo first brings the session's saved and uncommitted work back to this PC. Files that git ignores, such as .env and build output, are deleted with the sandbox folder." };

test("Dispose asks before it ends a sandbox session; Cancel sends nothing more and the button ends it", browserTest, async (t) => {
  const fixture = await phoneFixture({ inactive: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const sent = [];
  // The route's own answers are covered by test/dispose-ends-session.test.mjs.
  await page.route("**/api/dispose", (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    sent.push(body.confirmed === true);
    return route.fulfill({ json: body.confirmed ? { status: "Disposed", detail: body.target } : { confirm } });
  });
  await page.goto(`${fixture.url}`);
  await page.getByRole("button", { name: /^Show \d+ inactive$/ }).click();
  const choose = async () => {
    await page.getByRole("button", { name: /^Actions for/ }).last().click();
    await page.getByRole("menuitem", { name: "Dispose" }).click();
  };
  const dialog = page.getByRole("alertdialog", { name: confirm.title });
  await choose();
  await dialog.waitFor();
  assert.equal(await page.getByText("Disposed").count(), 0, "a question is not reported as done");
  if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/dispose-dialog-390.png` }); }
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(sent, [false]);
  await choose();
  await dialog.getByRole("button", { name: confirm.button }).click();
  await page.getByText(/^Disposed/).first().waitFor();
  assert.deepEqual(sent, [false, false, true]);
});
