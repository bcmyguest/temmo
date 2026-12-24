// A phone page over 1 or 15 projects, one with a name of 24 letters, the longest allowed, for the tests of the phone's row and Projects page.
import { chromium } from "playwright-core";
import { phoneFixture } from "../../tools/smoke-ui.mjs";

export const LONG = "northern-lights-forecast";
export const MANY = ["anchor-cli", "buoy-docs", "copper-cli", "field-guide", "harbor-api", "marsh-birds", "lantern-web", "moss-notes", "orchard-sync", "paper-trail", "river-maps", "seed-vault", LONG];

/** Opens hash on a phone; recent is the browser's list of opened projects, newest first. */
export async function openPhone(t, { width = 390, height = 844, hash = "home", moreProjects = MANY, recent = [], ...options } = {}) {
  const fixture = await phoneFixture({ threads: true, moreProjects, ...options });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true })).newPage();
  await page.addInitScript(ids => { if (!localStorage.getItem("temmo:recent-projects")) localStorage.setItem("temmo:recent-projects", JSON.stringify(ids)); }, recent);
  await page.goto(fixture.url + "/#" + hash.replace("PROJECT", fixture.project));
  return { fixture, page, bar: page.getByRole("navigation", { name: "Sections" }), row: page.getByRole("navigation", { name: "Switch project" }) };
}

/** Waits until the project's menu marks this page as the open one. */
export const shown = (page, name) => page.locator('nav[aria-label^="Pages of "] [aria-current=page]').filter({ hasText: name }).waitFor();

export const level = (page, name) => page.waitForFunction(want => new URLSearchParams(location.hash.slice(1)).get("level") === want, name);
