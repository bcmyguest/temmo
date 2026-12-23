// Chat message controls are at least 24 px in each direction and named, and a team graph that holds links is a group, not an image.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic } from "../lib/config.ts";
import { encodeEnvelope } from "../lib/agui.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const MIN = 24;

for (const [name, options] of [
  ["phone", { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }],
  ["desktop", { viewport: { width: 1024, height: 768 } }],
]) {
  test(`${name}: every control in a chat message has a name and is at least ${MIN} px`, browserTest, async (t) => {
    const fixture = await phoneFixture();
    t.after(() => fixture.close());
    const [from, session] = fixture.address.split("#");
    fixture.inject(broadcastTopic(fixture.project), encodeEnvelope("msg", { from, session, to: "all", ts: new Date().toISOString(), body: "Build is green." }));
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const page = await (await browser.newContext(options)).newPage();
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    const message = page.locator("[data-message-id]").filter({ hasText: "Build is green." });
    await message.getByRole("button", { name: "Reply to " + fixture.address }).waitFor();
    const controls = await message.getByRole("button").evaluateAll(all => all.map(el => {
      const { width, height } = el.getBoundingClientRect();
      return { name: el.getAttribute("aria-label") || el.textContent.trim(), width, height };
    }));
    assert.ok(controls.length >= 3, JSON.stringify(controls));
    for (const control of controls) assert.ok(control.name && control.width >= MIN && control.height >= MIN, JSON.stringify(control));
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-chat.png` });
  });

  test(`${name}: the team map is a group whose teams open by keyboard`, browserTest, async (t) => {
    const fixture = await phoneFixture();
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const page = await (await browser.newContext(options)).newPage();
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=patterns");
    const link = page.getByRole("link", { name: "Open team release" }).first();
    await link.waitFor();
    assert.equal(await page.locator("[role=img] [role=link]").count(), 0, "no link sits inside an image");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-teams.png` });
    await link.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("pattern") === "release");
  });
}
