// The composer without OpenShell leads with the recommendation and the install command, above the choice to go on
// without a sandbox. TEMMO_SHOT_DIR=<dir> also writes each state.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { OPENSHELL_INSTALL } from "../lib/openshell-install.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const shots = process.env.TEMMO_SHOT_DIR;

test("without OpenShell the composer leads with the install command, and it fits a phone", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async (t) => {
  const bin = tempDir(t, "temmo-install-bin-");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\n");
  chmodSync(join(bin, "claude"), 0o755);
  const fixture = await phoneFixture({ peers: "claude", env: { PATH: [bin, dirname(process.execPath)].join(":") }, models: async () => ({ claude: ["opus"] }) });
  t.after(() => fixture.close());
  // The fixture's own setting is the folder; the shipped default is OpenShell.
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), "{}");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 844 }, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
    await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
    await page.getByRole("textbox", { name: "Prompt" }).fill("Fix the redirect after sign-in");
    const notice = page.getByRole("region", { name: "No sandbox for this session" });
    const command = notice.getByText(OPENSHELL_INSTALL, { exact: true });
    await command.waitFor();
    const box = await command.boundingBox();
    const recommended = await notice.getByText(/^Recommended: install OpenShell on the computer that runs Temmo\./).boundingBox();
    const accept = await notice.getByRole("button", { name: "Run on this machine, no sandbox" }).boundingBox();
    assert.ok(recommended.y < box.y && box.y < accept.y, "the recommendation, its command, then the way around it");
    assert.ok(box.x >= 0 && box.x + box.width <= width, "the long URL wraps");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
    if (phone) assert.ok((await notice.getByRole("button", { name: "Copy code" }).boundingBox()).height >= 44, "a 44 px touch target on a phone");
    if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `install-${width}.png`), animations: "disabled" }); }
    await context.close();
  }
});
