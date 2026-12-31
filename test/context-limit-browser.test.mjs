// The context limit from the user's Claude settings on a session's sheet, its card and in History, at phone and desktop width.
// TEMMO_SHOT_DIR=<dir> also writes each screen.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { readJson } from "../lib/store.ts";
import { reportContext } from "../lib/usage.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const NAME = "Trace reconnect";

test("the card, the sheet and History count to the configured window", browserTest, async (t) => {
  const fixture = await phoneFixture({ homeSessions: true });
  t.after(() => fixture.close());
  const claude = join(dirname(fixture.configHome), ".claude");
  mkdirSync(claude, { recursive: true });
  writeFileSync(join(claude, "settings.json"), JSON.stringify({ autoCompactWindow: 250_000 }));
  const registry = join(fixture.stateDir, fixture.project, "registry");
  const file = readdirSync(registry).filter(name => name.endsWith(".json")).map(name => join(registry, name)).find(path => readJson(path).name === NAME);
  const record = readJson(file);
  writeState(file, { ...record, model: "claude-opus-5-5" });
  await reportContext({ enabled: true, stateDir: fixture.stateDir, project: fixture.project, peer: "claude", session: record.id.split("#")[1] }, 210_000, { send: async () => {} });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  if (shots) mkdirSync(shots, { recursive: true });

  for (const width of [360, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    page.setDefaultTimeout(scaled(15_000));
    const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}-${width}.png`), animations: "disabled" }); };
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll");
    const target = level => page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level, ...(level === "session" ? { harness: "claude", session: record.id } : {}) }));

    await page.goto(fixture.url + "/#level=home");
    await page.getByRole("button", { name: /^Show \d+ inactive$/ }).click();
    const card = page.locator(`[data-session="${record.id}"]`);
    await card.getByRole("button", { name: "Actions for " + record.id }).click();
    await page.getByRole("menuitem", { name: "Show session details" }).click();
    assert.match(await card.locator("[data-context]").innerText(), /210k of 250k · 84%/);
    await fits();
    await shot("card");

    await target("session");
    await page.getByRole("button", { name: "Session actions for " + record.id }).click();
    await page.getByRole("menuitem", { name: "Context", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Context" });
    await sheet.getByText("210k of 250k before it compacts · 84%").waitFor();
    await sheet.getByText("The model's own maximum is 1M.").waitFor();
    await fits();
    await shot("sheet");
    if (width === 1280) {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Context 210k of 250k · 84% · near full" }).waitFor();
      await shot("header");
    }

    await target("compactions");
    await page.getByText(/40k before it compacts/).first().waitFor();
    await fits();
    await shot("history");
    await page.close();
  }
});
