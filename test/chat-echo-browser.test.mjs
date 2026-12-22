import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

test("a sent message shows before the server answers, once after it, and goes when the send fails", {
  skip: process.env.TEMMO_BROWSER_TEST !== "1",
  timeout: 30_000,
}, async (t) => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: /^Send · / });
  const bubble = text => page.locator("[data-message-id]").filter({ hasText: text });

  let release = Promise.withResolvers();
  await page.route("**/api/send", async route => { await release.promise; await route.continue(); }, { times: 1 });
  await composer.fill("Shown at once");
  await send.click();
  await bubble("Shown at once").locator("[data-receipt=sending]").waitFor();
  assert.deepEqual(fixture.messageDeliveries("Shown at once"), [], "the server has not seen it yet");
  release.resolve();
  await bubble("Shown at once").locator("[data-receipt=sending]").waitFor({ state: "detached" });
  await bubble("Shown at once").waitFor();
  assert.equal(await bubble("Shown at once").count(), 1);

  release = Promise.withResolvers();
  await page.route("**/api/send", async route => { await release.promise; await route.fulfill({ status: 502, json: { error: "Messaging service unavailable" } }); }, { times: 1 });
  await composer.fill("Never delivered");
  await send.click();
  await bubble("Never delivered").waitFor();
  release.resolve();
  await page.getByText("Messaging service unavailable", { exact: true }).waitFor();
  await bubble("Never delivered").waitFor({ state: "detached" });
  assert.equal(await composer.inputValue(), "Never delivered");
});
