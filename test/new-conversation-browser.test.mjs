// The New conversation screen (docs/phone-ui.md "Start a session from the phone"): the thread sheet, the base branch, no task panel.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { gatewayCli } from "./helpers/gateway-cli.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR;
const PHONE = { isMobile: true, hasTouch: true };

async function open(t, options, context) {
  const fixture = await phoneFixture({ threads: 3, gitRepo: true, peers: "claude,codex", ...options });
  t.after(() => fixture.close());
  const root = fixture.threads[1].worktree;
  execFileSync("git", ["branch", "release/2.0"], { cwd: root });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage(context);
  await page.addInitScript(theme => localStorage.setItem("theme", theme), context.colorScheme || "dark");
  const starts = [];
  await page.route("**/api/start", route => {
    starts.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ status: "started", detail: "started" }) });
  });
  return { fixture, page, starts };
}

async function compose(page, fixture) {
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.getByRole("button", { name: "New thread in " + fixture.project }).first().click();
  await page.getByRole("heading", { name: "New thread", exact: true }).waitFor();
}

const shot = async (page, name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, name + ".png") }); } };

for (const [name, context] of [
  ["360-dark", { viewport: { width: 360, height: 780 }, colorScheme: "dark", ...PHONE }],
  ["390-light", { viewport: { width: 390, height: 844 }, colorScheme: "light", ...PHONE }],
  ["390-dark", { viewport: { width: 390, height: 844 }, colorScheme: "dark", ...PHONE }],
  ["desktop-dark", { viewport: { width: 1280, height: 860 }, colorScheme: "dark" }],
  ["desktop-light", { viewport: { width: 1280, height: 860 }, colorScheme: "light" }],
]) test("the thread sheet and the base branch at " + name, browserTest, async (t) => {
  const { fixture, page, starts } = await open(t, {}, context);
  await compose(page, fixture);
  const phone = Boolean(context.isMobile);
  assert.equal(await page.getByRole("button", { name: "Open tasks" }).count(), 0, "no task panel from the new thread screen");
  await shot(page, "new-" + name);

  const trigger = page.getByRole("button", { name: "Thread: New thread" });
  if (phone) assert.ok((await trigger.boundingBox()).height >= 44, "the thread control is a 44 px target");
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Start in" });
  const row = sheet.getByRole("option", { name: /^UI redesign/ });
  await row.waitFor();
  assert.match(await row.innerText(), /(Working|Quiet|Waiting on you|Failed) · .*agents?/s);
  assert.match(await row.innerText(), /feat\/ui-redesign-v2/);
  const finished = sheet.getByRole("button", { name: /^Finished · \d+/ });
  assert.equal(await finished.getAttribute("aria-expanded"), "false", "finished threads start folded");
  await page.waitForFunction(() => { const box = document.querySelector('[role="dialog"]'); return box.getAnimations().every(item => item.playState === "finished"); });
  const box = await sheet.boundingBox();
  if (phone) {
    assert.ok(box.height >= context.viewport.height * 0.85, "near full height on a phone");
    for (const option of await sheet.locator("[data-stop]").all()) if (await option.getAttribute("type") !== "search") assert.ok((await option.boundingBox()).height >= 44);
  } else assert.ok(box.x > 100 && box.width < 700, "a centred dialog on a wide screen");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "nothing overflows sideways");
  await shot(page, "sheet-" + name);
  await finished.click();
  await sheet.getByRole("option", { name: /^Old thread 1/ }).waitFor();

  const search = sheet.getByRole("searchbox", { name: "Search threads" });
  await search.fill("keep-focus");
  await row.waitFor({ state: "detached" });
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await sheet.waitFor({ state: "detached" });
  const chosen = page.getByRole("button", { name: "Thread: Composer keeps focus" });
  await chosen.waitFor();
  assert.equal(await chosen.evaluate(node => node === document.activeElement), true, "focus returns to the control");
  await chosen.press("Enter");
  await sheet.waitFor();
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  await chosen.click();
  await sheet.getByRole("option", { name: "New thread" }).click();
  await sheet.waitFor({ state: "detached" });

  // Local folder: the base shows, and another one moves the start to a new worktree and says so.
  const base = page.getByRole("button", { name: /^Branch: / });
  await base.waitFor();
  if (phone) assert.ok((await base.boundingBox()).height >= 44, "the base control is a 44 px target");
  await base.click();
  await page.getByRole("option", { name: /release\/2\.0/ }).first().click();
  const notice = page.locator('[data-new-session-status="switched"]');
  await notice.waitFor();
  assert.match(await notice.innerText(), /Switched to New worktree, from release\/2\.0\. The local folder stays on main\./);
  await shot(page, "switched-" + name);
  await page.getByRole("textbox", { name: "Prompt" }).fill("Port the fix");
  await page.getByRole("button", { name: "Start session" }).click();
  await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
  assert.equal(starts[0].place, "worktree");
  assert.equal(starts[0].base, "release/2.0");
  assert.equal(starts[0].thread, undefined);
});

test("going back to the local folder drops the picked base", browserTest, async (t) => {
  const { fixture, page, starts } = await open(t, {}, { viewport: { width: 390, height: 844 }, ...PHONE });
  await compose(page, fixture);
  await page.getByRole("button", { name: /^Branch: / }).click();
  await page.getByRole("option", { name: /release\/2\.0/ }).first().click();
  await page.getByRole("button", { name: /^Back to/ }).click();
  await page.locator('[data-new-session-status="switched"]').waitFor({ state: "detached" });
  // Choosing New worktree by hand afterwards starts without the dropped base.
  await page.getByRole("combobox", { name: /Environment/ }).click();
  await page.getByRole("option", { name: "New worktree" }).click();
  await page.getByRole("button", { name: "Branch: from main" }).waitFor();
  await page.getByRole("combobox", { name: /Environment/ }).click();
  await page.getByRole("option", { name: "Local folder" }).click();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Stay here");
  await page.getByRole("button", { name: "Start session" }).click();
  await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
  assert.equal(starts[0].base, undefined);
  assert.notEqual(starts[0].place, "worktree");
});

for (const width of [390, 1280]) test("another base on OpenShell keeps the start in the sandbox at " + width, browserTest, async (t) => {
  const bin = tempDir(t, "temmo-new-conversation-bin-");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '{\"loggedIn\":true}'\n", { mode: 0o755 });
  gatewayCli(bin);
  const env = { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"), TEMMO_OPENSHELL_SANDBOX: "dev-box" };
  const { fixture, page, starts } = await open(t, { peers: "claude", env, models: async () => ({ claude: ["opus"] }) }, width === 390 ? { viewport: { width, height: 844 }, ...PHONE } : { viewport: { width, height: 860 } });
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), "{}");
  await compose(page, fixture);
  const place = page.getByRole("combobox", { name: /Environment/ });
  await place.filter({ hasText: "OpenShell" }).waitFor();
  await page.getByRole("button", { name: "Branch: from main" }).click();
  await page.getByRole("option", { name: /release\/2\.0/ }).first().click();
  await page.getByRole("button", { name: "Branch: from release/2.0" }).waitFor();
  assert.match(await place.innerText(), /OpenShell/);
  assert.equal(await page.locator('[data-new-session-status="switched"]').count(), 0, "nothing moved, so nothing to say");
  await shot(page, "openshell-" + width);
  await page.getByRole("textbox", { name: "Prompt" }).fill("Port the fix");
  await page.getByRole("button", { name: "Start session" }).click();
  await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
  assert.equal(starts[0].place, "openshell");
  assert.equal(starts[0].base, "release/2.0");
  // Leaving the sandbox is a named choice, and the base picked for the sandbox does not follow it to the host.
  await place.click();
  await page.getByRole("option", { name: "New worktree" }).click();
  await page.getByRole("button", { name: "Branch: from main" }).waitFor();
});

for (const place of ["Tasks page", "project chat's Tasks panel"]) test("a touch drag on the task graph scrolls the " + place, browserTest, async (t) => {
  const { fixture, page } = await open(t, { kanban: true }, { viewport: { width: 390, height: 844 }, ...PHONE });
  if (place === "Tasks page") {
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=tasks");
    await page.getByRole("button", { name: /^View: / }).click();
    // By keyboard: a press needs no still target while the menu's opening animation runs.
    await page.getByRole("menuitemradio", { name: "Graph" }).press("Enter");
  } else {
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    await page.getByRole("button", { name: "Open tasks", exact: true }).click();
    await page.getByRole("button", { name: "Graph", exact: true }).click();
  }
  await page.getByRole("region", { name: "Graph canvas" }).waitFor();
  const top = () => page.evaluate(() => { let sum = 0; for (let at = document.querySelector('[aria-label="Graph canvas"]'); at && at.getAttribute("role") !== "dialog"; at = at.parentElement) sum += at.scrollTop; return sum; });
  const before = await top();
  const session = await page.context().newCDPSession(page);
  // Raw touches: Chromium's synthetic scroll gesture moves nothing in a headless page.
  const touch = (type, y) => session.send("Input.dispatchTouchEvent", { type, touchPoints: y ? [{ x: 195, y }] : [] });
  await touch("touchStart", 650);
  for (let y = 640; y >= 350; y -= 10) { await touch("touchMove", y); await page.evaluate(() => new Promise(requestAnimationFrame)); }
  await touch("touchEnd");
  const until = Date.now() + 5000;
  while (await top() < before + 100 && Date.now() < until) await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.ok(await top() >= before + 100, "the drag scrolled the graph");
});
