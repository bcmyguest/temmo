// Home, the thread list across projects, the unread count and the Away control, with live-sized content at phone and wide sizes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { PRS, UNREAD, fleetFixture, routePrs } from "./helpers/fleet-fixture.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const VIEWS = { "level=home": "Home", "level=inbox": "Decisions", "level=progress": "Recent progress", "level=pull-requests": "Pull requests",
  "project=jev-debugger&level=project": "Chat", "project=jev-debugger&level=tasks": "Tasks", "project=jev-debugger&level=thread&thread=th_00000000000000a1": "UI redesign" };

for (const [size, options] of Object.entries({
  "360 px": { viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true },
  "412 px": { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  "1440 px": { viewport: { width: 1440, height: 900 } },
})) test("Home, threads and the Away control at " + size, browserTest, async (t) => {
  const phone = options.viewport.width < 768;
  const fixture = await fleetFixture();
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  await routePrs(page, fixture);
  await page.goto(fixture.url + "/#home");
  const main = page.getByRole("main"), sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  const list = sidebar.getByRole("region", { name: "Threads in every project" });
  const openList = async () => { if (phone) await main.getByRole("button", { name: "All threads", exact: true }).click(); };

  // Home: what waits, then what works, then recent threads, then one line for the pull requests.
  const line = main.locator("[data-home-prs]");
  await line.getByText(`Pull requests · ${PRS} open`).waitFor();
  await main.locator("[data-recent-threads]").waitFor();
  const tops = await main.evaluate(node => ['[data-group="waiting"]', '[data-group="working"]', "[data-recent-threads]", "[data-home-prs]"]
    .map(selector => node.querySelector(selector)?.getBoundingClientRect().top ?? null).filter(top => top !== null));
  assert.ok(tops.length >= 4, "Home draws its sections: " + tops);
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), "Home's sections are in order");
  assert.deepEqual(await main.getByRole("region", { name: "PR flow" }).getByRole("listitem").locator("a").allTextContents(), ["#4 Old change 4"], "only the PR that can land keeps its card");

  // The unread count on Home opens the list of those threads.
  const homeCount = main.locator("[data-unread-count]");
  assert.equal(await homeCount.textContent(), UNREAD + " unread");
  await homeCount.click();
  await list.waitFor();
  assert.equal(await list.locator("[data-fleet-thread]").count(), UNREAD);
  const count = list.locator("[data-unread-count]");
  assert.equal(await count.getAttribute("aria-pressed"), "true");
  await count.click();

  // With no project picked, every group shows, each row names its project, and the projects follow.
  assert.deepEqual(await list.locator("[data-fleet-group]").evaluateAll(nodes => nodes.map(node => node.dataset.fleetGroup)), ["unread", "recent"]);
  await list.getByRole("button", { name: /Unread change 1 / }).getByText("billing-api").waitFor();
  // A phone lists the projects on their own page.
  const projects = sidebar.getByRole("navigation", { name: "Threads" });
  assert.equal(await page.locator("[data-project-row]").count(), phone ? 0 : 7);
  if (!phone) assert.ok((await projects.boundingBox()).y >= (await list.boundingBox()).y + (await list.boundingBox()).height, "projects sit below the threads");
  if (phone) assert.ok((await list.locator("[data-fleet-thread]").first().boundingBox()).height >= 44);

  // Opening an unread thread reads it, here and in the count. Its project's list shows every thread, and Back returns to the unread ones.
  await count.click();
  await list.getByRole("button", { name: /Unread change 1 / }).click();
  await main.getByRole("heading", { level: 1, name: /Unread change 1 / }).waitFor();
  assert.match(page.url(), /thread=th_/);
  if (!phone) await sidebar.getByRole("heading", { name: "My threads" }).waitFor();
  await page.goBack();
  await list.locator('[data-unread-count][aria-pressed="true"]').waitFor();
  await count.click();
  await page.goto(fixture.url + "/#home");
  await main.locator(`[data-unread-count="${UNREAD - 1}"]`).waitFor();

  // One Away control at one place on every screen; the title keeps its words at 360 px.
  const away = page.locator("[data-away-control]");
  const spots = [];
  const spot = async where => {
    assert.equal(await away.count(), 1, where + " has one Away control");
    const box = await away.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= options.viewport.width, where + " shows it whole");
    spots.push([where, Math.round(box.x + box.width), Math.round(box.y + box.height / 2)]);
  };
  if (phone) { await openList(); await list.waitFor(); await spot("thread list"); }
  for (const [view, title] of Object.entries(VIEWS)) {
    await page.goto(fixture.url + "/#" + view);
    await main.getByRole("heading", { level: 1, name: phone && title === "Tasks" ? "jev-debugger" : title, exact: true }).waitFor();
    if (!phone || !/level=(thread|project)/.test(view)) await spot(view);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, view + " does not scroll sideways");
  }
  // A wide thread and project chat carry more buttons of their own, so the shared place is checked on the others.
  const shared = spots.filter(([where]) => phone || /level=(home|inbox|progress|pull-requests)$/.test(where));
  const right = shared.map(([, x]) => x), middle = shared.map(([, , y]) => y);
  assert.ok(Math.max(...right) - Math.min(...right) <= 16 && Math.max(...middle) - Math.min(...middle) <= 8, "the control keeps its place: " + JSON.stringify(spots));

  // A phone's chat keeps one icon in its header: Away leads that menu with its state, and the icon tells when it is not off.
  if (phone) for (const view of ["project=jev-debugger&level=project", "project=jev-debugger&level=thread&thread=th_00000000000000a1"]) {
    await page.goto(fixture.url + "/#" + view);
    const menu = main.getByRole("button", { name: /^Chat actions/ });
    const pick = async (state, choice) => {
      await menu.click();
      const first = page.getByRole("menuitem").first();
      assert.equal(await first.innerText(), "Away\n" + state);
      await first.click();
      await page.getByRole("menuitemradio", { name: choice }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      assert.match(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), /^Chat actions/);
    };
    await pick("Off", /Hold away/);
    await main.getByRole("button", { name: "Chat actions, away on", exact: true }).locator("[data-away-mark]").waitFor();
    await pick("On", /Hold present/);
    await main.getByRole("button", { name: "Chat actions", exact: true }).waitFor();
    assert.equal(await page.locator("[data-away-mark]").count(), 0);
  }

  // Pull requests of every project keep the project list, and start no thread in a project they do not name.
  await page.goto(fixture.url + "/#level=pull-requests");
  await main.getByRole("heading", { level: 1, name: "Pull requests" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^New thread in / }).count(), 0);
  if (phone) await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Projects", exact: true }).click();
  await page.locator("[data-project-row]").first().waitFor();
  assert.equal(await page.locator("[data-project-row]").count(), 7);

  await page.goto(fixture.url + "/#home");
  await away.click();
  await page.getByRole("menuitemradio", { name: /Hold away/ }).waitFor();
  await page.keyboard.press("Escape");

  // A read thread leaves Unread for its state: the working one shows under Working.
  await openList();
  const working = list.getByRole("button", { name: /UI redesign/ });
  await working.click();
  await main.getByRole("heading", { level: 1, name: "UI redesign" }).waitFor();
  await page.goto(fixture.url + "/#home");
  await openList();
  await list.locator('[data-fleet-group="unread"]').waitFor();
  await list.locator('[data-fleet-group="unread"]').getByRole("button", { name: /UI redesign/ }).waitFor({ state: "detached" });
  await working.waitFor();

  // The bell counts decisions alone, and the Decisions number is what that page lists.
  const bell = page.locator("[data-state-push]");
  assert.doesNotMatch(await bell.getAttribute("aria-label"), /unread/);
  const total = Number(await bell.getAttribute("data-decisions"));
  await page.goto(fixture.url + "/#level=inbox");
  await page.getByRole("region", { name: "Decisions", exact: true }).getByText("Waiting on you · " + total, { exact: true }).waitFor();
});
