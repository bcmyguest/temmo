// In the light theme, the Working chip and an @mention in the operator's own message have at least 4.5:1 contrast.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const MIN = 4.5;

/** An element's text contrast against the backgrounds painted behind it, measured on a canvas; runs in the page. */
function contrast(el) {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  const luminance = () => {
    const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map(byte => byte / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const fill = color => { paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); };
  const layers = [];
  for (let node = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  fill("white");
  layers.forEach(fill);
  const back = luminance();
  fill(getComputedStyle(el).color);
  const text = luminance();
  return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
}

for (const width of [360, 1024]) {
  test(`${width} px, light theme: the Working chip and an own-message mention are readable`, browserTest, async (t) => {
    const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    await page.addInitScript(() => localStorage.setItem("theme", "light"));
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    await page.getByRole("textbox", { name: /message/i }).first().fill("@claude check the build");
    await page.getByRole("button", { name: /^Send/ }).last().click();
    const mention = page.locator("[data-message-id] [data-mention]").first();
    await mention.waitFor();
    assert.equal(await page.locator("html.dark").count(), 0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-mention.png` });
    const measured = { mention: await mention.evaluate(contrast) };
    if (width >= 768) {
      await page.locator(`[data-session="${fixture.threads[0].sessions[0]}"]`).first().click();
      const chip = page.locator('[data-chip="working"]').first();
      await chip.waitFor();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-chip.png` });
      measured.chip = await chip.evaluate(contrast);
    }
    t.diagnostic(JSON.stringify(measured));
    for (const [name, ratio] of Object.entries(measured)) assert.ok(ratio >= MIN, `${name} ${ratio.toFixed(2)}:1`);
  });
}
