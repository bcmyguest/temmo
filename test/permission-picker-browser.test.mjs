// The new-thread composer's permission picker (docs/phone-ui.md "Start a session from the phone"): it opens on the
// configured permissionDefault and a pick rides on the start as permissionMode.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

test("the permission pill shows the configured default and a pick is sent with the start", browserTest, async (t) => {
  const fixture = await phoneFixture({ peers: "claude" });
  t.after(() => fixture.close());
  const config = join(dirname(fixture.stateDir), ".config", "temmo");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "defaults.json"), JSON.stringify({ permissionDefault: "accept-edits", startPlace: "folder", codeMode: false }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const starts = [];
  await page.route("**/api/start", route => {
    starts.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ status: "started", detail: "started", permissionMode: "auto" }) });
  });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
  const pill = page.getByRole("button", { name: /^Permission: / });
  await pill.waitFor();
  assert.equal(await pill.getAttribute("aria-label"), "Permission: accept-edits");

  await pill.click();
  await page.getByRole("option", { name: /^auto/ }).click();
  assert.equal(await pill.getAttribute("aria-label"), "Permission: auto");
  if (process.env.TEMMO_PICKER_SHOT) {
    await pill.click();
    await page.getByRole("listbox", { name: "Permission mode" }).waitFor();
    await page.waitForTimeout(500); // the popover's open animation
    await page.screenshot({ path: process.env.TEMMO_PICKER_SHOT });
    await page.keyboard.press("Escape");
  }
  await page.getByRole("textbox", { name: "Prompt" }).fill("Tidy the docs");
  await page.getByRole("button", { name: "Start session" }).click();
  await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
  assert.equal(starts.length, 1);
  assert.equal(starts[0].permissionMode, "auto");
});
