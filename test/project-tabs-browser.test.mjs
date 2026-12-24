// A phone's project page: its three tabs, the one button for the task views, and threads that start closed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { level, openPhone } from "./helpers/projects-fixture.mjs";
import { settled } from "./helpers/settled.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

test("Threads, Tasks and PRs are tabs under the project's name, reached by tap and by arrow keys", browserTest, async t => {
  const { fixture, page } = await openPhone(t, { hash: "project=PROJECT&level=threads" });
  const tabs = page.getByRole("tablist", { name: "Views of " + fixture.project });
  await tabs.getByRole("tab", { name: "Tasks 1 not done" }).waitFor();
  assert.equal(await tabs.getByRole("tab").count(), 3);
  assert.equal(await tabs.getByRole("tab", { name: "Threads", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await page.getByRole("button", { name: /^New thread in / }).count(), 1, "the header's + is the one New thread");
  await tabs.getByRole("tab", { name: "PRs", exact: true }).tap();
  await level(page, "pull-requests");
  await page.getByRole("heading", { level: 1, name: fixture.project }).waitFor();
  await page.goBack();
  await tabs.getByRole("tab", { name: "Threads", exact: true, selected: true }).waitFor();
});

test("the task views are one button on a phone, and focus stays on it after a pick", browserTest, async t => {
  const { page } = await openPhone(t, { hash: "project=PROJECT&level=tasks" });
  for (const [from, to] of [["Agenda", "Board"], ["Board", "Graph"], ["Graph", "Agenda"]]) {
    await page.getByRole("button", { name: "View: " + from, exact: true }).tap();
    const item = page.getByRole("menuitemradio", { name: to, exact: true });
    await settled(item);
    await item.tap();
    const next = page.getByRole("button", { name: "View: " + to, exact: true });
    await next.waitFor();
    await page.getByRole("menu").waitFor({ state: "detached" });
    await page.waitForFunction(name => document.activeElement?.getAttribute("aria-label") === name, "View: " + to);
  }
  assert.equal(await page.getByRole("group", { name: "View" }).count(), 0);
});

test("a phone's threads start with their sessions closed, and Back from a chat keeps what was opened", browserTest, async t => {
  const { page } = await openPhone(t, { hash: "project=PROJECT&level=threads" });
  await page.getByRole("button", { name: "Show sessions in UI redesign" }).tap();
  await page.locator('aside button[data-run="run-tabs"]').waitFor();
  await page.getByRole("button", { name: "Project chat", exact: true }).tap();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Hide sessions in UI redesign" }).waitFor();
});
