// The Agenda in a browser: every badge shows its Waiting on you count, a review card opens its diff, and Accept clears it everywhere.
// TEMMO_SHOT_DIR=<dir> also writes the page at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic } from "../lib/config.ts";
import { addTask, askTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { reviewFixture } from "./helpers/review-fixture.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const HOUR = 3_600_000;

/** decision-first: one agent question, one task question and one build to review; decision-second holds one approval. */
async function agendaFixture(t) {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const home = dirname(fixture.stateDir), now = Date.now();
  const doc = reviewFixture(join(home, fixture.project));
  addTask(doc, { id: "diff-cache", title: "Pin the review diff cache to the submitted commit", priority: "P0" }, now - HOUR);
  askTask(doc, "diff-cache", { text: "Cache the diff by commit or by branch head?", options: ["By commit", "By branch head"], by: "claude" }, now - HOUR / 4);
  const file = (id, title, status, extra = {}) => { addTask(doc, { id, title, status, priority: "P2" }, now - 2 * HOUR); Object.assign(doc.tasks.at(-1), extra); };
  file("bus-route", "Route sandboxed task writes through the bus", "building", { owner: fixture.address });
  file("feature-list", "Render the feature list from the store", "blocked", { blockers: ["bus-route"] });
  for (let i = 0; i < 14; i++) file("backlog-" + i, "Backlog task " + i, i % 3 ? "open" : "decided");
  for (let i = 0; i < 12; i++) file("done-" + i, "Finished task " + i, "done");
  writeStore(taskStoreFile(fixture.project, { HOME: home, XDG_DATA_HOME: join(home, "data") }), doc);
  return fixture;
}

test("the Agenda opens first, its count is every badge's count, and accepting its review lowers them together", browserTest, async (t) => {
  const fixture = await agendaFixture(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const url = `${fixture.url}/#project=${fixture.project}&level=tasks`;
  const open = async (width, colorScheme) => {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 768 }, colorScheme, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(url);
    await page.getByRole("heading", { name: "Waiting on you · 3" }).waitFor({ timeout: scaled(15_000) });
    return page;
  };

  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
      const page = await open(width, colorScheme);
      const shot = name => page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" });
      await shot("agenda");
      await page.getByRole("button", { name: /^Backlog/ }).click();
      await page.getByRole("button", { name: /^Show 4 more/ }).scrollIntoViewIfNeeded();
      await shot("agenda-backlog");
      await page.getByText("View the diff").first().click();
      await page.locator("[data-diff-review]").getByText("1 file changed").waitFor({ timeout: scaled(15_000) });
      await page.locator("[data-diff-review]").scrollIntoViewIfNeeded();
      await shot("agenda-diff");
      await page.goto(fixture.url + "/#level=inbox");
      await page.getByRole("heading", { name: "Waiting on you · 4" }).waitFor();
      await shot("inbox");
      await page.close();
    }
  }

  const phone = await open(360, "light");
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
  // Decisions on the phone bar counts every project: this one's 3 and decision-second's approval.
  await phone.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Decisions, 4 waiting on you" }).waitFor();
  await phone.close();

  const page = await open(1024, "light");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  const agrees = async (project, total) => {
    await page.getByRole("heading", { name: "Waiting on you · " + project }).waitFor({ timeout: scaled(15_000) });
    await sidebar.locator(`[aria-label="${total} waiting on you"]`).waitFor();
    await page.locator(`[data-decisions="${total}"]`).first().waitFor();
    // No thread row stands for these items, so the group keeps its heading and links to them.
    const group = sidebar.getByRole("region", { name: "Waiting on you", exact: true });
    await group.getByRole("button", { name: "Waiting on you " + project }).waitFor();
    await group.getByRole("button", { name: project + " in Decisions" }).waitFor();
  };
  await agrees(3, 4);
  const waiting = page.getByRole("region", { name: "Waiting on you", exact: true }).last();
  await waiting.getByText("View the diff").click();
  await waiting.locator("[data-diff-review]").getByText("1 file changed").waitFor({ timeout: scaled(15_000) });
  await waiting.getByRole("button", { name: "Accept build" }).click();
  await agrees(2, 3);
  await page.getByRole("button", { name: /^Done · 13/ }).waitFor();
  await page.goto(fixture.url + "/#level=home");
  await page.locator('[data-decisions-link="3"]').getByText("3 waiting on you").waitFor();
  const cards = page.getByRole("region", { name: "Waiting on you", exact: true });
  await cards.getByRole("heading", { name: "Waiting on you · 3" }).waitFor();
  await cards.getByRole("button", { name: /^\d( more)? in Decisions$/ }).waitFor();
  // A prompt only the terminal answers is listed and counted; it offers no button but Skip.
  await page.goto(url);
  fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "approval-view", mode: "terminal", from: "claude", harness: "claude",
    id: "4d5e6f7a8b9c", tool: "Bash", summary: "make deploy", expiresAt: Date.now() + HOUR }));
  await agrees(3, 4);
  const prompt = waiting.locator("[data-terminal]");
  await prompt.getByText("Answer in the terminal").waitFor();
  assert.deepEqual((await prompt.getByRole("button").allInnerTexts()).filter(name => name !== "Skip"), []);
  // Back on the project, the Board opened by hand is remembered.
  await page.goto(url);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await page.goto(fixture.url + "/#level=home");
  await page.locator("[data-decisions-link]").waitFor();
  await page.goto(url);
  await page.getByLabel("Status columns").waitFor();
});
