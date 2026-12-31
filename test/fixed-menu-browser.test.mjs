// A project's menu and the phone's bar keep their items, order and place on every page; outside a project there is no project menu.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const OUTSIDE = ["home", "inbox", "progress"];
// Each page with the item it marks; a phone's chat marks Threads, which lists every chat.
const PAGES = fixture => [
  [{ level: "tasks" }, "Tasks", "Tasks"],
  [{ level: "pull-requests" }, "PRs", "PRs"],
  [{ level: "project" }, "Threads", "Chat"],
  [{ level: "thread", thread: fixture.threads[0].id }, "Threads", ""],
  [{ level: "session", harness: "claude", session: fixture.address }, "Threads", ""],
  [{ level: "session" }, "", ""],
  [{ level: "patterns" }, "", ""],
  [{ level: "compactions" }, "", ""],
];

/** Each button of a menu: its words without the count, and its box. */
const places = menu => menu.getByRole("button").evaluateAll(nodes => nodes.map(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return [node.innerText.replace(/\d+|not done/g, "").trim(), ...[x, y, width, height].map(Math.round)];
}));

for (const [width, height] of [[320, 568], [390, 844], [1440, 900]]) {
  test(`at ${width}x${height} the project's menu stays put on every page and only its mark moves`, browserTest, async t => {
    const phone = width < 768;
    const fixture = await phoneFixture({ threads: true });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone })).newPage();
    const menu = page.getByRole("navigation", { name: "Pages of " + fixture.project }), bar = page.getByRole("navigation", { name: "Sections" });
    await page.goto(fixture.url + "/#home");
    await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
    const barPlaces = await places(bar);
    let first;
    for (const [hash, onPhone, onDesktop] of [...phone ? [[{ level: "threads" }, "Threads"]] : [], ...PAGES(fixture)]) {
      const name = JSON.stringify(hash), mark = phone ? onPhone : onDesktop;
      await page.evaluate(to => { location.hash = to; }, new URLSearchParams({ project: fixture.project, ...hash }).toString());
      await menu.waitFor();
      await page.waitForFunction(want => (document.querySelector('nav[aria-label^="Pages of "] [aria-current]')?.innerText.replace(/\d+|not done/g, "").trim() || "") === want, mark);
      const now = await places(menu);
      first ??= now;
      assert.deepEqual(now.map(([label]) => label), phone ? ["Factory", "Threads", "Tasks", "PRs"] : ["Chat", "Tasks", "PRs"], name);
      assert.deepEqual(now, first, name + " moves the project's menu");
      assert.deepEqual(await places(bar), barPlaces, name + " moves the bar");
      assert.equal(await menu.locator("[aria-current]").count(), mark ? 1 : 0, name);
    }
    for (const hash of [...OUTSIDE, ...phone ? ["level=projects", "level=threads"] : []]) {
      await page.evaluate(to => { location.hash = to; }, hash);
      await menu.waitFor({ state: "detached" });
      assert.deepEqual(await places(bar), barPlaces, hash + " moves the bar");
    }
  });
}
