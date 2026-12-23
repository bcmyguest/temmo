// Home cards and the session header name the model and show a context percentage where the model's window is listed.
// TEMMO_SHOT_DIR=<dir> also writes Home at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { readJson } from "../lib/store.ts";
import { reportContext } from "../lib/usage.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const MODELS = { "Trace reconnect": "claude-opus-5-5", "Review notes": "claude-unlisted-with-a-long-name-9" };
const METERS = { "Trace reconnect": "150k of 1M · 15%", "Review notes": "150k tokens" };

test("Home names each session's model, and a listed one gets a context percentage", browserTest, async (t) => {
  const fixture = await phoneFixture({ homeSessions: true });
  t.after(() => fixture.close());
  const registry = join(fixture.stateDir, fixture.project, "registry");
  const ids = {};
  for (const file of readdirSync(registry).filter(name => name.endsWith(".json"))) {
    const record = readJson(join(registry, file));
    if (!MODELS[record.name]) continue;
    ids[record.name] = record.id;
    writeState(join(registry, file), { ...record, model: MODELS[record.name] });
    await reportContext({ enabled: true, stateDir: fixture.stateDir, project: fixture.project, peer: "claude", session: record.id.split("#")[1] }, 150_000);
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 768 }, colorScheme, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(fixture.url + "/#level=home");
    await page.getByRole("button", { name: /^Show \d+ inactive$/ }).click({ timeout: scaled(15_000) });
    for (const [name, model] of Object.entries(MODELS)) {
      const line = page.locator(`[data-session="${ids[name]}"] [data-session-model]`);
      await line.waitFor({ timeout: scaled(15_000) });
      assert.equal(await line.innerText(), `${ids[name].slice(0, 15)} · ${model}`);
      await page.getByRole("button", { name: `Open ${name} · ${model}`, exact: true }).waitFor({ timeout: scaled(5_000) });
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "Home does not scroll sideways");
    for (const [name, text] of Object.entries(METERS)) {
      const card = page.locator(`[data-session="${ids[name]}"]`);
      await card.getByRole("button", { name: "Actions for " + ids[name] }).click();
      await page.getByRole("menuitem", { name: "Show session details" }).click();
      assert.equal(await card.locator("[data-context]").innerText(), "· context " + text);
    }
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `cards-${width}-${colorScheme}.png`), animations: "disabled" });
    }
    // The session header hides its context button below 640 px.
    if (width === 1024) for (const [name, text] of Object.entries(METERS)) {
      await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: ids[name] }));
      await page.getByRole("button", { name: "Context " + text, exact: true }).waitFor({ timeout: scaled(15_000) });
    }
    await page.close();
  }
});
