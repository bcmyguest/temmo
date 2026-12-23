// A phone drops background tabs, so a draft must come back after a reload; Start and add another keeps the composer open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

test("chat and New session drafts survive a reload, and a second thread starts without leaving", browserTest, async t => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(scaled(15_000));
  const started = [];
  let fail = true;
  await page.route("**/api/start", route => {
    started.push(route.request().postDataJSON().prompt);
    return route.fulfill({ status: 201, json: fail ? { status: "failed", detail: "no slot" } : { status: "started", session: fixture.address } });
  });
  await page.goto(fixture.url + "/#project=" + fixture.project);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("half a thought");
  await page.reload();
  await message.waitFor();
  assert.equal(await message.inputValue(), "half a thought");

  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Threads", exact: true }).click();
  const create = page.getByRole("button", { name: /^New (thread|session)/ }).first();
  await create.click();
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("Fix the login test");
  await page.getByRole("button", { name: "Close new session" }).click();
  await page.reload();
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Threads", exact: true }).click();
  await create.click();
  assert.equal(await prompt.inputValue(), "Fix the login test");

  const another = page.getByRole("button", { name: "Start and add another" });
  await another.click();
  await page.getByText("failed · no slot").waitFor();
  assert.equal(await prompt.inputValue(), "Fix the login test", "a failed start keeps the prompt");
  fail = false;
  await another.click();
  await page.getByText("Started “Fix the login test”").waitFor();
  assert.equal(await prompt.inputValue(), "");
  if (process.env.TEMMO_SHOT) await page.screenshot({ path: process.env.TEMMO_SHOT });
  assert.deepEqual(started, ["Fix the login test", "Fix the login test"]);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.waitForURL(url => new URLSearchParams(url.hash.slice(1)).get("session") === fixture.address);
});
