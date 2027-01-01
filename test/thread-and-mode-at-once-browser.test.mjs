// Thread, away and permission-mode controls move when pressed and go back with the reason.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const REFUSED = { status: 500, json: { error: "disk full" } };
const PEERS = "claude,codex,cursor,opencode";

async function open(t, hash, { width = 1280, prepare, ...options } = {}) {
  const fixture = await phoneFixture(options);
  t.after(() => fixture.close());
  await prepare?.(fixture);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  await page.goto(`${fixture.url}/#${hash(fixture)}`);
  return { page, fixture };
}

/** Holds each POST to a route that `match` accepts until `answer` gives the reply; `sent` lists them. */
async function held(page, url, match = () => true) {
  const waiting = [], sent = [];
  await page.route(url, async route => {
    const body = route.request().postDataJSON();
    if (route.request().method() !== "POST" || !match(body)) return route.fallback();
    sent.push(body);
    await route.fulfill(await new Promise(resolve => waiting.push(resolve)));
  });
  return { sent, answer: reply => waiting.shift()(reply) };
}
const saving = page => page.getByText("Saving…").first().waitFor();
const refused = page => page.locator("[data-action-failure]").filter({ hasText: "disk full" }).first().waitFor();
const shot = (page, name) => process.env.TEMMO_SHOT_DIR && page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/${name}.png`, animations: "disabled" });

test("renaming and archiving a thread and its bell show at once and go back when refused", browserTest, async t => {
  const { page, fixture } = await open(t, at => "project=" + at.project, { threads: true, peers: PEERS });
  const [thread] = fixture.threads;
  const row = page.locator(`[data-thread="${thread.id}"]`), menu = page.locator(`[data-thread-menu="${thread.id}"]`);
  const post = await held(page, "**/api/thread", body => body.op !== "seen");
  await menu.click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Sidebar redesign");
  await page.keyboard.press("Enter");
  await row.getByText("Sidebar redesign").waitFor();
  await saving(page);
  post.answer(REFUSED);
  await refused(page);
  await row.getByText("UI redesign").waitFor();

  const bell = page.locator(`[data-listen="${thread.sessions[0]}"]`);
  assert.equal(await bell.getAttribute("aria-pressed"), "true");
  await bell.click();
  await page.locator(`[data-listen="${thread.sessions[0]}"][aria-pressed="false"]`).waitFor();
  post.answer(REFUSED);
  await page.locator(`[data-listen="${thread.sessions[0]}"][aria-pressed="true"]`).waitFor();

  // A thread at work stays listed when archived, so this one is idle.
  const idle = page.locator(`[data-thread="${fixture.threads.at(-1).id}"]`), settled = page.getByRole("button", { name: /^Settled/ });
  if (!await idle.isVisible()) await settled.click();
  await page.locator(`[data-thread-menu="${fixture.threads.at(-1).id}"]`).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await idle.waitFor({ state: "detached" });
  post.answer(REFUSED);
  await idle.waitFor();
  assert.deepEqual(post.sent.map(body => body.op), ["rename", "listen", "status"]);
});

test("a saved change gives way to the server's next state and does not come back", browserTest, async t => {
  const { page, fixture } = await open(t, at => "project=" + at.project, { threads: true, peers: PEERS });
  const [thread] = fixture.threads, row = page.locator(`[data-thread="${thread.id}"]`);
  const post = await held(page, "**/api/thread", body => body.op !== "seen");
  await page.locator(`[data-thread-menu="${thread.id}"]`).click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Sidebar redesign");
  await page.keyboard.press("Enter");
  await row.getByText("Sidebar redesign").waitFor();
  // Answered as saved, while the server's own title stays as another device set it.
  post.answer({ json: { thread: { ...thread, title: "Sidebar redesign" } } });
  for (const word of ["first", "second"]) {
    fixture.inject(fixture.broadcast[0], `A ${word} new state`);
    await page.getByText(`A ${word} new state`).first().waitFor();
    await row.getByText(thread.title, { exact: true }).waitFor();
    assert.equal(await row.getByText("Sidebar redesign").count(), 0);
  }
});

for (const width of [360, 1280]) test(`clearing the held away mode shows at once and goes back when refused at ${width}px`, browserTest, async t => {
  const { page } = await open(t, () => "level=home", { width });
  const away = page.locator("[data-away-control]").first();
  await away.click();
  const saved = page.waitForResponse("**/api/afk");
  await page.getByRole("menuitemradio", { name: /^Hold away/ }).click();
  await saved;
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.locator('[data-away-control][aria-label*="held"]').first().waitFor();
  const post = await held(page, "**/api/afk");
  await page.locator("[data-away-control]:not([disabled])").first().click();
  await page.getByRole("menuitemradio", { name: /^Automatic/ }).click();
  await page.locator('[data-away-control]:not([aria-label*="held"])').first().waitFor();
  await saving(page);
  assert.deepEqual(post.sent.map(body => body.clear), [true]);
  post.answer(REFUSED);
  await refused(page);
  await page.locator('[data-away-control][aria-label*="held"]').first().waitFor();
});

// The fixture's session as a runner-owned one that waits for a permission.
function ownedRecord(fixture, permissionMode = "accept-edits") {
  const label = fixture.address.split("#")[1], dir = join(fixture.stateDir, fixture.project, "owned");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, label + ".json"), JSON.stringify({ v: 1, label, address: fixture.address, harness: "claude", project: fixture.project, place: "folder", permissionMode, status: "idle" }));
  // The runner says so on the bus, which sends the page a new state.
  fixture.inject(fixture.broadcast[0], "Permission mode is " + permissionMode);
}
async function ownedApproval(fixture) {
  ownedRecord(fixture);
  const label = fixture.address.split("#")[1];
  fixture.inject(fixture.broadcast[0], JSON.stringify({ v: 1, kind: "approval", from: "claude", session: label, harness: "claude", owned: true, id: "0123456789ab", tool: "Bash", summary: "npm test", expiresAt: Date.now() + 600_000 }));
}

for (const width of [360, 1280]) for (const mode of ["full-access", "supervised"]) test(`a change to ${mode} is shown as asked for, and in force only once confirmed, at ${width}px`, browserTest, async t => {
  const { page, fixture } = await open(t, at => "project=" + at.project + "&level=session&harness=claude&session=" + encodeURIComponent(at.address), { width, prepare: ownedApproval });
  const post = await held(page, "**/api/command");
  const trigger = page.getByRole("button", { name: /^Permission mode: / });
  const pick = async () => { await trigger.click(); await page.getByRole("menuitem", { name: new RegExp("^" + mode) }).click(); await page.getByText(`Changing to ${mode}…`).waitFor(); };
  await pick();
  assert.match(await trigger.textContent(), /Mode: accept-edits/, "the mode in force stays named");
  assert.ok(await trigger.isDisabled(), "a second press is blocked");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  await shot(page, `mode-${mode}-${width}`);
  post.answer(REFUSED);
  await refused(page);
  assert.match(await trigger.textContent(), /Mode: accept-edits/);
  assert.equal(await page.getByText(/^Changing to/).count(), 0);
  await pick();
  post.answer({ json: { status: "succeeded", detail: "Permission mode " + mode } });
  ownedRecord(fixture, mode);
  await inForce(page, mode);
  assert.equal(await page.getByText(/^Changing to/).count(), 0);
  assert.equal(post.sent.length, 2);
});

const inForce = (page, mode) => page.getByRole("button", { name: `Permission mode: ${mode}. Change it` }).waitFor({ timeout: 10_000 });

for (const late of [false, true]) test(`a mode changed back elsewhere is shown, with this page's own change confirmed ${late ? "after" : "before"} that`, browserTest, async t => {
  const { page, fixture } = await open(t, at => "project=" + at.project + "&level=session&harness=claude&session=" + encodeURIComponent(at.address), { prepare: ownedApproval });
  const post = await held(page, "**/api/command"), waiting = page.getByText("Changing to full-access…");
  const confirm = async () => { post.answer({ json: { status: "succeeded", detail: "Mode changed" } }); await page.getByText("Mode changed").first().waitFor(); };
  await inForce(page, "accept-edits");
  await page.getByRole("button", { name: /^Permission mode: / }).click();
  await page.getByRole("menuitem", { name: /^full-access/ }).click();
  await waiting.waitFor();
  if (!late) await confirm();
  ownedRecord(fixture, "full-access");
  await inForce(page, "full-access");
  assert.equal(await waiting.count(), 0, "a mode in force is not also shown as asked for");
  ownedRecord(fixture, "accept-edits");
  await inForce(page, "accept-edits");
  if (late) await confirm();
  await inForce(page, "accept-edits");
  assert.equal(await waiting.count(), 0);
});
