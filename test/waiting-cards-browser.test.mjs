// Waiting cards in a browser at phone and desktop width: Return opens and closes its note, controls are 44 px on a phone, and an answer and a return note land.
// TEMMO_SHOT_DIR=<dir> also writes the Agenda and Decisions pages in both themes.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { taskStoreFile } from "../lib/tasks.ts";
import { longAgenda } from "./helpers/long-agenda.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const shots = process.env.TEMMO_SHOT_DIR;

async function open(browser, url, width, colorScheme) {
  const phone = width < 768;
  const page = await browser.newPage({ viewport: { width, height: phone ? 800 : 900 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
  await page.goto(url);
  await page.getByRole("heading", { name: /^Waiting on you · \d+/ }).waitFor({ timeout: scaled(15_000) });
  return page;
}

test("waiting cards share one row of controls on a phone and a desktop", browserTest, async t => {
  const fixture = await longAgenda(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const tasks = `${fixture.url}/#project=${fixture.project}&level=tasks`, inbox = fixture.url + "/#level=inbox";

  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) for (const [name, url] of [["agenda", tasks], ["decisions", inbox]]) {
      const page = await open(browser, url, width, colorScheme);
      const shot = part => page.screenshot({ path: join(shots, `${name}${part}-${width}-${colorScheme}.png`), animations: "disabled" });
      await shot("");
      await page.getByText("View the diff").first().scrollIntoViewIfNeeded();
      await shot("-review");
      await page.close();
    }
  }

  for (const width of [360, 1024]) {
    const page = await open(browser, inbox, width, "dark");
    const decisions = page.getByRole("region", { name: "Decisions", exact: true });
    const review = decisions.getByRole("listitem").filter({ hasText: "sidebar-width" });
    const accept = review.getByRole("button", { name: "Accept build" });
    const back = review.getByRole("button", { name: "Return", exact: true });
    await accept.scrollIntoViewIfNeeded();
    const tops = await Promise.all([accept, back, review.getByRole("button", { name: "View the diff" })].map(async button => Math.round((await button.boundingBox()).y)));
    assert.equal(new Set(tops).size, 1, `one row at ${width}px: ${tops}`);

    await back.click();
    const note = review.getByRole("textbox", { name: /^Return note/ });
    assert.equal(await note.evaluate(node => node === document.activeElement), true, "the note takes the focus");
    await page.keyboard.press("Escape");
    await note.waitFor({ state: "detached" });
    assert.equal(await back.evaluate(node => node === document.activeElement), true, "Escape gives the focus back to Return");

    await back.click();
    if (width === 360) {
      const small = await decisions.locator("input, textarea, li button, [data-card] button").evaluateAll(nodes => nodes
        .map(node => [node.getAttribute("aria-label") || node.textContent, node.getBoundingClientRect().height]).filter(([, height]) => height < 44));
      assert.deepEqual(small, [], "every field and button is at least 44 px tall");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
    await page.close();
  }

  const page = await open(browser, tasks, 1024, "light");
  await page.getByRole("button", { name: /^Show \d+ more/ }).first().click();
  const card = page.getByRole("listitem").filter({ hasText: "diff-cache" }).last();
  await card.getByRole("textbox", { name: /^Answer for/ }).fill("By commit");
  await card.getByRole("button", { name: "Answer", exact: true }).click();
  await page.getByRole("textbox", { name: "Answer for Pin the review diff cache to the submitted commit" }).waitFor({ state: "detached", timeout: scaled(15_000) });

  const review = page.getByRole("listitem").filter({ hasText: "sidebar-width" }).last();
  await review.getByRole("button", { name: "Return", exact: true }).click();
  const send = review.getByRole("button", { name: "Send", exact: true });
  assert.equal(await send.isDisabled(), true, "a return needs a note");
  await page.keyboard.type("Keep the width per project.");
  await send.click();
  await review.waitFor({ state: "detached", timeout: scaled(15_000) });
  const home = dirname(fixture.stateDir), store = taskStoreFile(fixture.project, { HOME: home, XDG_DATA_HOME: join(home, "data") });
  const { decision } = JSON.parse(readFileSync(store, "utf8")).tasks.find(task => task.id === "sidebar-width").review;
  assert.deepEqual([decision.action, decision.note], ["return", "Keep the width per project."]);
});
