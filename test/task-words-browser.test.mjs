// The Tasks page in a browser at phone and desktop width: one column, one switch, one count, and the last good tasks when the store breaks.
// TEMMO_SHOT_DIR=<dir> also writes every view in both themes.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { addProgress, taskStoreFile } from "../lib/tasks.ts";
import { longAgenda } from "./helpers/long-agenda.mjs";
import { settled } from "./helpers/settled.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const WAIT = { timeout: scaled(15_000) };

async function open(browser, url, width, colorScheme) {
  const phone = width < 768;
  const page = await browser.newPage({ viewport: { width, height: phone ? 800 : 900 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
  await page.goto(url);
  await page.getByRole("heading", { name: /^Waiting on you · \d+/ }).waitFor(WAIT);
  return page;
}

test("the Tasks page keeps one column, one switch and the last good tasks", browserTest, async t => {
  const fixture = await longAgenda(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const url = `${fixture.url}/#project=${fixture.project}&level=tasks`;
  const home = dirname(fixture.stateDir), store = taskStoreFile(fixture.project, { HOME: home, XDG_DATA_HOME: join(home, "data") });
  const good = readFileSync(store, "utf8"), left = JSON.parse(good).tasks.filter(task => task.status !== "done").length;

  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
      const page = await open(browser, url, width, colorScheme);
      const shot = name => page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" });
      await shot("tasks-agenda");
      await page.getByRole("heading", { name: /^(Working now|Stopped) · \d+/ }).first().scrollIntoViewIfNeeded();
      await shot("tasks-progress");
      for (const name of ["Board", "Graph", "Shipped"]) {
        if (width === 360) await page.getByRole("button", { name: /^View: / }).click();
        const view = page.getByRole(width === 360 ? "menuitemradio" : "button", { name, exact: true });
        await settled(view);
        await view.click();
        await shot("tasks-" + name.toLowerCase());
      }
      await page.close();
    }
  }

  for (const width of [360, 1024]) {
    const page = await open(browser, url, width, "dark");
    const phone = width === 360;
    const views = page.getByRole("group", { name: "View" });
    // A phone's views are one button above the list, so only a wide screen has a switch to line up.
    if (!phone) {
      const [bar, column] = await Promise.all([views, page.locator("[data-agenda]")].map(part => part.boundingBox()));
      assert.ok(Math.abs(bar.x - column.x) <= 1 && Math.abs(bar.width - column.width) <= 1, `the switch and the list line up at ${width}px: ${JSON.stringify([bar, column])}`);
    }
    if (width === 1024) await page.getByLabel(`${left} tasks not done`).waitFor(WAIT);
    if (phone) {
      const view = page.getByRole("button", { name: "View: Agenda" });
      assert.ok((await view.boundingBox()).height >= 44, "the view button is 44 px tall");
      await view.focus();
      await page.keyboard.press("Enter");
      const board = page.getByRole("menuitemradio", { name: "Board", exact: true });
      await settled(board);
      await board.click();
      await page.getByRole("button", { name: "View: Board" }).waitFor();
    } else {
      const board = views.getByRole("button", { name: "Board", exact: true });
      await board.focus();
      await page.keyboard.press("Enter");
      assert.equal(await board.getAttribute("aria-pressed"), "true");
    }
    if (width === 360) assert.ok((await page.getByRole("combobox", { name: /^Move / }).first().boundingBox()).height >= 44, "a Move list is 44 px tall");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
    await page.close();
  }

  const page = await open(browser, url, 360, "light");
  const asked = await browser.newPage(), built = await browser.newPage();
  await asked.goto(url + "&task=diff-cache");
  await built.goto(url + "&task=sidebar-width");
  const controls = [asked.getByRole("button", { name: "By commit", exact: true }), asked.getByRole("textbox", { name: /^Answer for / }),
    built.getByRole("button", { name: "Accept build" }), built.getByRole("button", { name: "Return", exact: true })];
  for (const control of controls) {
    await control.waitFor(WAIT);
    assert.ok(await control.isEnabled(), "a readable store takes the answer");
  }
  // A note that fits in the folded lines of a wide card gets no button.
  const middle = JSON.parse(good);
  addProgress(middle, "building-0", { by: fixture.address, text: "Middle note. ".repeat(50) }, Date.now());
  writeFileSync(store, JSON.stringify(middle));
  for (const [width, buttons] of [[360, 1], [1440, 0]]) {
    const tab = await open(browser, url, width, "light");
    const { title } = middle.tasks.find(task => task.id === "building-0");
    await tab.getByRole("button", { name: title, exact: true }).click();
    // The Agenda row shows this note too, until the task page replaces it.
    const note = tab.getByRole("button", { name: "Message about " + title, exact: true }).getByText(/^Middle note\./);
    await note.waitFor(WAIT);
    await tab.waitForFunction(([node, want]) => (node.scrollHeight > node.clientHeight) === Boolean(want), [await note.elementHandle(), buttons]);
    await settled(note);
    assert.equal(await tab.getByRole("button", { name: /^Show the whole note on/ }).count(), buttons);
    await tab.close();
  }

  // A note stored as many entries is one folded note on its card.
  const long = JSON.parse(good), noted = long.tasks.find(task => task.id === "building-0");
  noted.progress = [];
  addProgress(long, "building-0", { by: fixture.address, text: `Start of the note. ${"The sidebar keeps its width. ".repeat(100)}End of the note.` }, Date.now());
  assert.ok(noted.progress.length > 5);
  writeFileSync(store, JSON.stringify(long));
  for (const [width, theme] of [[360, "light"], [360, "dark"], [1440, "light"], [1440, "dark"]]) {
    const tab = await open(browser, url, width, theme);
    await tab.getByRole("button", { name: noted.title, exact: true }).click();
    const note = tab.getByText(/^Start of the note\./), more = tab.getByRole("button", { name: "Show the whole note on " + noted.title });
    await more.waitFor(WAIT);
    assert.equal(await note.count(), 1, "the entries read as one note");
    const folded = await note.boundingBox();
    assert.ok(folded.height < 150, `the note is folded: ${folded.height}px`);
    if (shots) await tab.screenshot({ path: join(shots, `note-folded-${width}-${theme}.png`), animations: "disabled" });
    await more.focus();
    await tab.keyboard.press("Enter");
    await tab.getByRole("button", { name: "Show less of the whole note on " + noted.title }).waitFor(WAIT);
    assert.ok((await note.boundingBox()).height > folded.height * 2, "the whole note opens");
    assert.match(await note.textContent(), /End of the note\.$/);
    if (shots) await tab.screenshot({ path: join(shots, `note-open-${width}-${theme}.png`), animations: "disabled" });
    await tab.close();
  }
  writeFileSync(store, "{ broken");
  const alert = page.getByRole("alert").filter({ hasText: "Task store is invalid" });
  await alert.waitFor(WAIT);
  assert.match(await alert.textContent(), /The tasks below are the last good copy\..*Task questions and builds cannot be answered until then\./);
  const waiting = page.getByRole("region", { name: "Waiting on you" });
  // Prompts from agents still wait; the group is empty once they are skipped.
  const skips = waiting.getByRole("button", { name: "Skip", exact: true });
  for (let left = await skips.count(); left > 0; left--) {
    await skips.first().click();
    await skips.nth(left - 1).waitFor({ state: "detached", ...WAIT });
  }
  await waiting.getByText("Unknown while the task store is invalid.").waitFor(WAIT);
  assert.equal(await waiting.getByText("Nothing waits on you.").count(), 0);
  for (const tab of [asked, built]) await tab.getByRole("alert").filter({ hasText: "Task store is invalid" }).waitFor(WAIT);
  for (const control of controls) assert.ok(await control.isDisabled(), "an unreadable store takes no answer");
  assert.ok(await page.getByRole("heading", { name: /^(Working now|Stopped) · \d+/ }).first().isVisible(), "the last good tasks stay on the page");
  if (shots) await page.screenshot({ path: join(shots, "tasks-invalid-360-light.png"), animations: "disabled" });
  writeFileSync(store, good);
  await alert.waitFor({ state: "detached", ...WAIT });
  await built.getByRole("alert").filter({ hasText: "Task store is invalid" }).waitFor({ state: "detached", ...WAIT });
  assert.ok(await controls[2].isEnabled(), "a repaired store takes the answer again");
});
