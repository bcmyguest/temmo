// The Cmd-J palette over every project's threads, and the phone's Search tab that opens it.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

// Set TEMMO_SCREENSHOTS to a directory to keep the 390x844 phone and 1280 wide desktop shots.
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const OTHER = "decision-second";
const RANKS = ["Needs you", "Failed", "Done", "Working", "Idle"];

// The second project's threads: a pinned one whose session is gone (Done, though the sidebar files it under Pinned) and an archived one.
function otherThreads() {
  const now = Date.now();
  const thread = (id, title, extra) => ({ id, project: OTHER, title, sessions: ["claude#0000000000000009"], leadSession: "claude#0000000000000009",
    status: "active", createdAt: now - 7200_000, updatedAt: now - 120_000, ...extra });
  return [
    thread("th_00000000000000d1", "Publish the release notes", { pinned: true, branch: "docs/release-notes" }),
    thread("th_00000000000000d2", "Retired spike", { status: "archived", updatedAt: now }),
  ];
}

async function open(t, options) {
  const fixture = await phoneFixture({ peers: "claude", threads: true, otherThreads: otherThreads() });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  return { page, fixture };
}

// The palette's rows in order, as [title, project, status].
async function rowsOf(dialog) {
  await dialog.locator("[data-quick-open-row]").first().waitFor();
  return dialog.locator("[data-quick-open-row]").evaluateAll(items => items.map(item => {
    const [title, project, status] = [...item.querySelectorAll("span")].map(span => span.textContent);
    return [title, project, status];
  }));
}

test("Ctrl+J at 1280 wide ranks every project's threads, and a pick opens the other project's thread", browserTest, async (t) => {
  const { page, fixture } = await open(t, { viewport: { width: 1280, height: 860 } });
  await page.keyboard.press("Control+j");
  const dialog = page.getByRole("dialog", { name: "Jump to a thread" });
  await dialog.waitFor();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  assert.equal(focused, "Search threads", "the search field takes focus");
  const rows = await rowsOf(dialog);
  const ranks = rows.map(([, , status]) => Math.min(RANKS.indexOf(status), 3));
  assert.ok(ranks.every(rank => rank >= 0), "every row names a known status: " + JSON.stringify(rows));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "rows run needs you, failed, done, then the rest: " + JSON.stringify(rows));
  assert.deepEqual(rows.find(([title]) => title === "Publish the release notes"), ["Publish the release notes", OTHER, "Done"]);
  assert.deepEqual(rows.find(([title]) => title === "UI redesign"), ["UI redesign", fixture.project, "Working"], "a thread mid-turn reads Working, as the sidebar says");
  assert.ok(!rows.some(([title]) => title === "Retired spike"), "archived threads stay out");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "quick-open-1280.png"), animations: "disabled" });
  await page.keyboard.type("release");
  assert.deepEqual((await rowsOf(dialog)).map(([title]) => title), ["Publish the release notes"]);
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => location.hash.includes("th_00000000000000d1"));
  const hash = new URLSearchParams((await page.evaluate(() => location.hash)).slice(1));
  assert.deepEqual([hash.get("project"), hash.get("thread")], [OTHER, "th_00000000000000d1"]);
  await page.keyboard.press("Control+j");
  await dialog.waitFor();
  assert.equal(await dialog.getByRole("combobox").or(dialog.getByRole("textbox")).first().inputValue(), "", "the next search starts empty");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
});

test("the phone's Search tab opens the same palette at 390x844", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const bar = page.getByRole("navigation", { name: "Sections" });
  await bar.waitFor();
  await bar.getByRole("button", { name: "Search threads in every project", exact: true }).tap();
  const dialog = page.getByRole("dialog", { name: "Jump to a thread" });
  await dialog.waitFor();
  const rows = await rowsOf(dialog);
  assert.ok(rows.some(([, project]) => project === OTHER), "the phone lists the other project's threads: " + JSON.stringify(rows));
  const box = await dialog.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390 + 0.5, "the palette fits the phone width: " + JSON.stringify(box));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "quick-open-390.png"), animations: "disabled" });
});
