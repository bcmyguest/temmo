// A phone conversation keeps the project's pages and the bar under its composer, and gives their room to the keyboard.
import assert from "node:assert/strict";
import { test } from "node:test";
import { level, openPhone } from "./helpers/projects-fixture.mjs";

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
    await page.getByRole("tab", { name, selected: true }).waitFor();
  }
  await page.goto(fixture.url + "/" + chat);
  await bar.getByRole("button", { name: "Projects", exact: true }).tap();
  await page.locator("main > header").getByRole("button", { name: "Back", exact: true }).tap();
  await level(page, "project");
});
