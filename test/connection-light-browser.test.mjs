// The connection's light in the console: yellow, red and green over a page that does not move, and what an action does meanwhile.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { cutLink } from "./helpers/cut-link.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const light = (page, colour) => page.locator(`[data-connection="${colour}"]`);
const details = page => page.getByRole("button", { name: /^(Reconnecting|No connection)\. Details$/ });
const failures = page => page.locator("[data-action-failure]");

async function open(t, width, hash) {
  const fixture = await phoneFixture({ threads: 3, peers: "claude,codex" });
  t.after(() => fixture.close());
  const link = await cutLink(fixture.url);
  t.after(() => link.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(link.url + "/#" + hash.replace("PROJECT", "project=" + fixture.project));
  return { link, page };
}
/** Where everything on the page stands, without the light itself. */
const places = page => page.locator("header, main, [role=log], #composer").evaluateAll(nodes => nodes.map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return [x, y, width, height].map(Math.round).join(); }));

for (const width of [390, 1280]) test(`a lost connection moves nothing at ${width} px, says so, and turns green when it is back`, browserTest, async (t) => {
  const { link, page } = await open(t, width, "PROJECT&level=project");
  await page.locator("#composer").waitFor();
  await page.locator('[role="log"]').first().getByText("Use the new layout").waitFor();
  const before = await places(page);
  const text = await page.locator('[role="log"]').first().innerText();
  link.cut();
  await light(page, "yellow").waitFor();
  assert.deepEqual(await places(page), before);
  assert.equal(await page.locator('[role="log"]').first().innerText(), text, "the last content stays");
  assert.equal(await page.getByRole("alert").filter({ hasText: /\w/ }).count(), 0);
  await page.getByRole("status").filter({ hasText: /^Reconnecting$/ }).waitFor({ state: "attached" });

  const target = await details(page).boundingBox();
  assert.ok(target.width >= 44 && target.height >= 44, "a full tap target");
  const covered = await page.locator("header button, header a").evaluateAll((nodes, box) => nodes.filter(node => {
    const at = node.getBoundingClientRect(), x = at.x + at.width / 2, y = at.y + at.height / 2;
    return at.width && x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
  }).map(node => node.getAttribute("aria-label") || node.textContent), target);
  assert.deepEqual(covered, [], "it lies over the middle of no control");
  await details(page).click();
  const line = page.getByText(/^Reconnecting since .* This page is \d+\s(s|min) old\.$/);
  await line.waitFor();
  await page.keyboard.press("Escape");
  await line.waitFor({ state: "detached" });

  await details(page).click();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await light(page, "red").waitFor();
  await page.getByText(/^No connection since /).waitFor();
  assert.deepEqual(await places(page), before);

  link.mend();
  await light(page, "green").waitFor();
  await light(page, "green").waitFor({ state: "detached" });
  assert.equal(await details(page).count(), 0);
  assert.deepEqual(await places(page), before);
});

test("a message sent without a connection keeps its draft and says that it failed", browserTest, async (t) => {
  const { link, page } = await open(t, 390, "PROJECT&level=project");
  await page.locator("#composer").waitFor();
  link.cut();
  await light(page, "yellow").waitFor();
  await page.locator("#composer").fill("Is the build green?");
  await page.locator("form button[type=submit]").last().click();
  await failures(page).first().waitFor();
  assert.equal(await page.locator("#composer").inputValue(), "Is the build green?");
});

test("an approval answered without a connection stays open and says that it failed", browserTest, async (t) => {
  const { link, page } = await open(t, 1280, "level=inbox");
  const allow = page.getByRole("button", { name: "Allow", exact: true });
  await allow.waitFor();
  link.cut();
  await light(page, "yellow").waitFor();
  await allow.click();
  await failures(page).first().waitFor();
  assert.equal(await allow.count(), 1);
});

test("a page with nothing saved explains itself, and an unknown project keeps its box without a light", browserTest, async (t) => {
  const { link, page } = await open(t, 390, "PROJECT&level=project");
  await page.locator("#composer").waitFor();
  link.cut();
  await page.evaluate(() => { location.hash = "#level=inbox"; });
  await page.getByText("No connection yet, and nothing saved to show here.").waitFor();
  await light(page, "red").waitFor({ timeout: scaled(45_000) });
  await page.getByRole("alert").filter({ hasText: "nothing saved to show here" }).waitFor();
  link.mend();
  await light(page, "green").waitFor();
  assert.equal(await page.getByRole("alert").filter({ hasText: "nothing saved" }).count(), 0);

  await page.goto(link.url + "/#project=nope&level=project");
  await page.reload();
  await page.getByRole("alert").filter({ hasText: /\w/ }).first().waitFor();
  assert.equal(await page.locator("[data-connection]").count(), 0);
});

test("the pull request list stays without a connection", browserTest, async (t) => {
  const { link, page } = await open(t, 390, "level=pull-requests");
  const row = { number: 7, title: "Keep the list", url: "https://example.test/7", branch: "a", headSha: "abc", additions: 1, deletions: 1, task: null, approved: false, checks: "success", gate: { merge: false, reason: "the PR head is not approved" }, project: "demo", repo: "demo" };
  await page.route("**/api/pr-flow?*", route => route.fulfill({ json: { prs: [row], repos: [], enabled: false } }), { times: 1 });
  await page.reload();
  await page.getByText("Keep the list").first().waitFor();
  link.cut();
  await light(page, "yellow").waitFor();
  const asked = page.waitForEvent("requestfailed", request => request.url().includes("/api/pr-flow"));
  await page.evaluate(() => window.dispatchEvent(new Event("temmo:auto-merge")));
  await asked;
  assert.equal(await page.getByRole("alert").getByRole("button", { name: "Retry" }).count(), 0);
  assert.ok(await page.getByText("Keep the list").first().isVisible());

  await page.route("**/api/pr-flow?*", route => route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad Gateway</h1>" }), { times: 1 });
  await page.route("**/api/pr-flow?*", route => route.fulfill({ json: { prs: [{ ...row, title: "Read again" }], repos: [], enabled: false } }));
  link.mend();
  await page.getByText("Read again").first().waitFor();
  assert.equal(await page.getByRole("alert").getByRole("button", { name: "Retry" }).count(), 0);
});
