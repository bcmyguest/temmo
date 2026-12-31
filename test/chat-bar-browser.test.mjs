// A phone conversation keeps the project's pages and the bar under its composer, and gives their room to the keyboard.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic } from "../lib/config.ts";
import { level, openPhone, shown } from "./helpers/projects-fixture.mjs";
import { settled } from "./helpers/settled.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const chats = fixture => ({
  thread: { level: "thread", thread: fixture.threads[0].id },
  session: { level: "session", harness: "claude", session: fixture.address },
  project: { level: "project" },
});

for (const [width, height] of [[360, 640], [390, 844]]) {
  test(`at ${width}x${height} every chat shows its pages and the bar, whole and under the composer`, browserTest, async t => {
    const { fixture, page, bar, row } = await openPhone(t, { width, height });
    // Next.js puts the first address back while the page starts, so Home must be up before the link changes.
    await row.waitFor();
    const pages = page.getByRole("navigation", { name: "Pages of " + fixture.project });
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    for (const [name, chat] of Object.entries(chats(fixture))) {
      await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, ...chat }));
      await level(page, chat.level);
      await message.waitFor();
      assert.equal(await pages.locator("[aria-current=true]").innerText(), "Threads", name);
      assert.equal(await bar.locator("[aria-current=page]").innerText().then(text => text.replace(/^\d+\s*/, "").trim()), "Projects", name);
      assert.ok(await page.locator("main > header").getByRole("button", { name: /^Back/ }).isVisible(), name + " keeps its back arrow");
      for (const button of [...await pages.getByRole("button").all(), ...await bar.getByRole("button").all()]) {
        const box = await button.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
      }
      const [form, first, second] = [await page.locator("form:has(#composer)").boundingBox(), await pages.boundingBox(), await bar.boundingBox()];
      assert.ok(form.y + form.height <= first.y && first.y + first.height <= second.y + 0.5 && second.y + second.height <= height + 0.5, name + " overlaps: " + JSON.stringify([form, first, second]));
      assert.ok(first.height + second.height <= 90, "both rows stay slim");
      const header = await page.locator("main > header").boundingBox();
      assert.ok(form.y - header.y - header.height >= height * 0.4, name + " keeps room for messages: " + JSON.stringify([header, form]));
    }
  });
}

test("the rows leave for the keyboard, return when it closes, and stay while the chat scrolls", browserTest, async t => {
  const { fixture, page, bar } = await openPhone(t, { width: 360, height: 640 });
  await bar.waitFor();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, ...chats(fixture).session }));
  const message = page.getByRole("textbox", { name: "Message", exact: true }), pages = page.getByRole("navigation", { name: "Pages of " + fixture.project });
  await message.tap();
  await message.fill("Ship it");
  await bar.waitFor();
  // Chromium headless has no soft keyboard, so the window takes the height one would leave.
  await page.setViewportSize({ width: 360, height: 360 });
  await bar.waitFor({ state: "detached" });
  assert.equal(await pages.count(), 0);
  for (const name of [/^Send · /, "Send now"]) {
    const box = await page.getByRole("button", { name, exact: typeof name === "string" }).boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 360, name + ": " + JSON.stringify(box));
  }
  await page.setViewportSize({ width: 360, height: 640 });
  await bar.waitFor();
  await pages.waitFor();
  assert.equal(await message.evaluate(node => node === document.activeElement), true, "the box keeps its focus");
  await page.locator("main").hover();
  await page.mouse.wheel(0, -300);
  await page.mouse.wheel(0, 300);
  assert.ok(await bar.isVisible() && await pages.isVisible(), "scrolling hides nothing");
});

test("from a chat, Threads, Tasks and PRs open the project's pages, and Projects comes back to the chat", browserTest, async t => {
  const { fixture, page, bar } = await openPhone(t);
  await bar.waitFor();
  const chat = "#" + new URLSearchParams({ project: fixture.project, level: "project" });
  const pages = page.getByRole("navigation", { name: "Pages of " + fixture.project });
  for (const [name, want] of [["Threads", "threads"], [/^Tasks/, "tasks"], ["PRs", "pull-requests"]]) {
    await page.goto(fixture.url + "/" + chat);
    await pages.getByRole("button", { name, exact: typeof name === "string" }).tap();
    await level(page, want);
    await shown(page, name);
  }
  await page.goto(fixture.url + "/" + chat);
  await bar.getByRole("button", { name: "Projects", exact: true }).tap();
  await page.locator("main > header").getByRole("button", { name: "Back", exact: true }).tap();
  await level(page, "project");
});

test("a chat at its last message stays there as the keyboard opens and closes, and one scrolled up stays put", browserTest, async t => {
  const { fixture, page, bar } = await openPhone(t, { width: 360, height: 640 });
  await bar.waitFor();
  const [peer, session] = fixture.address.split("#");
  const say = output => fixture.inject(activityTopic(fixture.project), buildActivity({ project: fixture.project, peer, session }, peer, { type: "text", output }, new Date().toISOString()).message);
  for (let line = 1; line <= 12; line++) await say("Report " + line + " is long enough to fill two lines of a small phone's screen.");
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, ...chats(fixture).session }));
  const message = page.getByRole("textbox", { name: "Message", exact: true }), form = page.locator("form:has(#composer)");
  const inView = text => page.waitForFunction(([want]) => {
    const row = [...document.querySelectorAll("main p")].findLast(node => node.textContent.startsWith(want))?.getBoundingClientRect();
    return row && row.top >= document.querySelector("main > header").getBoundingClientRect().bottom && row.bottom <= document.querySelector("form:has(#composer)").getBoundingClientRect().top;
  }, [text]);
  await inView("Report 12 ");
  await message.tap();
  await page.setViewportSize({ width: 360, height: 360 });
  await bar.waitFor({ state: "detached" });
  await inView("Report 12 ");
  await page.setViewportSize({ width: 360, height: 640 });
  await bar.waitFor();
  await say("Report 13 arrives after the keyboard closed.");
  await inView("Report 13 ");
  const list = page.locator("main [role=log] > div").first();
  await list.hover();
  await page.mouse.wheel(0, -400);
  const top = await list.evaluate(node => new Promise(done => { let last = -1; const still = () => { if (node.scrollTop === last) done(last); else { last = node.scrollTop; setTimeout(still, 100); } }; still(); }));
  await page.setViewportSize({ width: 360, height: 360 });
  await bar.waitFor({ state: "detached" });
  assert.equal(await list.evaluate(node => node.scrollTop), top, "reading older messages is not interrupted");
  assert.ok(await form.isVisible());
});

test("Settings opens from the bar and from a chat's menu, and Back returns to the chat", browserTest, async t => {
  const { fixture, page, bar } = await openPhone(t);
  await bar.waitFor();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
  const pick = async name => {
    const item = page.getByRole("menuitem", { name, exact: true });
    await settled(item);
    await item.click();
  };
  const alertsAndBack = async () => {
    await page.locator('[data-settings-section="notifications"]').tap();
    await page.getByRole("radio").first().waitFor();
    await page.goBack();
    await page.locator('[data-settings-section="notifications"]').waitFor();
    await page.goBack();
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  };
  await bar.getByRole("button", { name: "Settings", exact: true }).tap();
  await alertsAndBack();
  await page.getByRole("button", { name: "Chat actions" }).tap();
  await pick("Settings");
  await alertsAndBack();
});
