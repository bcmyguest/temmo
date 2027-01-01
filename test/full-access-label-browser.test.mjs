// The new thread's permission pill in both places: a sandboxed start and a start on this machine.
// TEMMO_SHOT_DIR=<dir> also writes each at 390 and 1280 px.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { gatewayCli } from "./helpers/gateway-cli.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const shots = process.env.TEMMO_SHOT_DIR;

for (const [place, defaults, name] of [
  ["sandbox", {}, "Full access inside the sandbox"],
  ["machine", { startPlace: "folder", permissionDefault: "full-access" }, "Full access to this machine"],
]) test(`full access on a ${place} start reads "${name}"`, browserTest, async t => {
  const bin = tempDir(t, "temmo-full-access-bin-");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '{\"loggedIn\":true}'\n", { mode: 0o755 });
  gatewayCli(bin);
  const env = { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"), TEMMO_OPENSHELL_SANDBOX: "dev-box" };
  const fixture = await phoneFixture({ gitRepo: true, env, models: async () => ({ claude: ["opus"] }) });
  t.after(() => fixture.close());
  writeFileSync(join(fixture.configHome, "temmo", "defaults.json"), JSON.stringify(defaults));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { isMobile: true, hasTouch: true } : {}) });
    await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
    await page.getByRole("button", { name: "New thread in " + fixture.project }).first().click();
    const pill = page.locator("[data-permission-pick=full-access]");
    await pill.waitFor();
    if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `full-access-${place}-${width}.png`), animations: "disabled" }); }
    assert.equal(await pill.getAttribute("aria-label"), "Permission: " + name);
    assert.equal((await pill.innerText()).trim(), name);
    const text = pill.getByText(name, { exact: true });
    assert.ok(await text.evaluate(node => node.scrollWidth <= node.clientWidth), `the words are not cut at ${width}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll at ${width}px`);
    await page.close();
  }
});
