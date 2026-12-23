// The session composer's Send button stays inside its card on a phone, where every action has its label.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SHOTS_DIR || "";

test("the composer's actions fit a phone and a desktop", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async (t) => {
  const fixture = await phoneFixture({ peers: "claude,codex" });
  t.after(() => fixture.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const width of [360, 390, 1024]) for (const scheme of ["light", "dark"]) {
    const phone = width < 640;
    const page = await browser.newPage({ viewport: { width, height: 740 }, isMobile: phone, hasTouch: phone, colorScheme: scheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: fixture.address }));
    const send = page.locator("form:has(#composer) button[type=submit]");
    await send.waitFor();
    await page.getByRole("button", { name: "Send now" }).waitFor();
    const over = await send.evaluate(button => button.getBoundingClientRect().right - button.closest("form").getBoundingClientRect().right);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/composer-${width}-${scheme}.png`, animations: "disabled" });
    assert.ok(over <= 0, `Send ends ${over} px past its card at ${width} px`);
    await page.close();
  }
});
