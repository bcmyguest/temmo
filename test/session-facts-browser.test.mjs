// A session's header says its model and where it runs in full, and opens every known fact in a sheet.
// TEMMO_SCREENSHOTS=<dir> also writes the header and the sheet at each width in both themes.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const PROJECT = "customer-billing-reports";
const TASK = "Review the unreviewed jev debugger changes and fix what fails, one pull request per fault\n\nStart with the adjudicate stage.";

/** A long-named project with a host session started by a sandboxed one, which names no model. */
async function setup(t) {
  const now = Date.now(), live = { pid: process.pid, pidStart: processStart(process.pid) };
  const lead = "claude#" + sessionLabel("facts-lead"), boxed = "claude#" + sessionLabel("facts-boxed"), old = "codex#" + sessionLabel("facts-old");
  const thread = (id, title, sessions) => ({ id, project: PROJECT, title, sessions, leadSession: sessions[0], status: "active", createdAt: now, updatedAt: now });
  const fixture = await phoneFixture({ threads: true, gitRepo: true, moreProjects: [PROJECT], peers: "claude,codex",
    moreThreads: [thread("th_00000000000000f1", TASK.slice(0, 60), [lead]), thread("th_00000000000000f2", "Untitled", [boxed]), thread("th_00000000000000f3", "Untitled", [old])] });
  t.after(() => fixture.close());
  const first = join(fixture.stateDir, fixture.project, "registry");
  const root = join(dirname(JSON.parse(readFileSync(join(first, fixture.address + ".json"), "utf8")).cwd), PROJECT);
  const registry = join(fixture.stateDir, PROJECT, "registry");
  mkdirSync(registry, { recursive: true });
  const record = (id, sessionId, fields) => writeState(join(registry, id + ".json"), { id, sessionId, cwd: root, harness: id.split("#")[0], seenAt: now, ...live, ...fields });
  record(lead, "facts-lead", { model: "claude-opus-5-6", identityName: "nightly-fixes", parent: boxed });
  record(boxed, "facts-boxed", { identityName: "planner", sandbox: true });
  record(old, "facts-old", { identityName: "elsewhere", cwd: undefined });
  const label = boxed.split("#")[1];
  mkdirSync(join(fixture.stateDir, PROJECT, "owned"), { recursive: true });
  writeState(join(fixture.stateDir, PROJECT, "owned", label + ".json"), { v: 1, label, address: boxed, harness: "claude", project: PROJECT, cwd: root, place: "openshell", status: "idle", updatedAt: now });
  const cfg = { stateDir: fixture.stateDir, project: PROJECT, peer: "claude", session: lead.split("#")[1], enabled: true };
  fixture.inject(activityTopic(PROJECT), buildActivity(cfg, "claude", { type: "prompt", input: TASK }, new Date(now).toISOString()).message);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const open = async (session, options) => {
    const page = await (await browser.newContext(options)).newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), options.colorScheme || "light");
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: PROJECT, level: "session", harness: session.split("#")[0], session }));
    await page.locator("[data-session-facts]").waitFor({ timeout: scaled(15_000) });
    return page;
  };
  return { open, root, lead, boxed, old };
}

const settled = locator => locator.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
const phone = width => ({ viewport: { width, height: 780 }, hasTouch: true, isMobile: true });

for (const width of [360, 412]) test(`${width} px: the model and the place read in full; a long project name gives way`, browserTest, async t => {
  const { open, root, lead, boxed } = await setup(t);
  const page = await open(lead, phone(width));
  const facts = page.locator("[data-session-facts]");
  assert.equal(await facts.innerText(), "Opus 5.6 · this machine");
  assert.equal(await facts.getAttribute("aria-label"), "Opus 5.6, this machine, session details");
  assert.deepEqual(await facts.evaluate(button => {
    const text = button.querySelector("span"), box = text.getBoundingClientRect(), before = getComputedStyle(button, "::before");
    const project = document.querySelector('header button[aria-label$=": switch project"]'), name = project.querySelector("span");
    return { whole: text.scrollWidth <= text.clientWidth + 1 && box.left >= 0 && box.right <= innerWidth, oneLine: box.height < 24,
      tall: parseFloat(before.height) >= 44 && parseFloat(getComputedStyle(project, "::before").height) >= 44, wide: parseFloat(before.width) >= 44,
      cut: name.scrollWidth > name.clientWidth, sameRow: Math.abs(project.getBoundingClientRect().top - button.getBoundingClientRect().top) < 2,
      still: document.documentElement.scrollWidth <= innerWidth };
  }), { whole: true, oneLine: true, tall: true, wide: true, cut: width === 360, sameRow: true, still: true });
  // Below the text, over each button's left quarter: the touch area belongs to that button.
  for (const button of [page.locator('header button[aria-label$=": switch project"]'), facts]) assert.equal(await button.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + box.width / 4, box.top + 40));
  }), true, "the touch area sits over its button");
  await facts.tap();
  const sheet = page.getByRole("dialog", { name: "Session details" });
  // The task arrives with the first snapshot after the thread list loads.
  await sheet.getByText(TASK.split("\n")[0]).first().waitFor();
  assert.deepEqual(await sheet.locator("dt").allInnerTexts(), ["Model", "Runs in", "Folder", "Branch", "Task"]);
  assert.deepEqual(await sheet.locator("dd").allInnerTexts(), ["Opus 5.6\nclaude-opus-5-6", "This machine", root, "main", TASK]);
  await settled(sheet);
  const parent = sheet.getByRole("button", { name: "Go to parent " + boxed });
  assert.equal(await parent.innerText(), "Parent: planner");
  assert.ok((await parent.boundingBox()).height >= 44);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  assert.equal(await facts.evaluate(button => button === document.activeElement), true, "focus returns to the button");
  await facts.tap();
  await parent.tap();
  await page.waitForFunction(id => location.hash.includes(encodeURIComponent(id)), boxed);
  await sheet.waitFor({ state: "detached" });
  await page.getByRole("heading", { level: 1, name: /planner/ }).waitFor();
});

test("a sandboxed session names its sandbox, and an unknown fact has no row", browserTest, async t => {
  const { open, root, boxed, old } = await setup(t);
  const page = await open(boxed, phone(360));
  const sheet = page.getByRole("dialog", { name: "Session details" });
  assert.equal(await page.locator("[data-session-facts]").innerText(), "sandbox");
  await page.locator("[data-session-facts]").tap();
  assert.deepEqual(await sheet.locator("dd").allInnerTexts(), ["OpenShell sandbox\n" + harnessSandboxName("claude", PROJECT), root, "main"]);
  const bare = await open(old, phone(360));
  assert.equal(await bare.locator("[data-session-facts]").innerText(), "Details");
  await bare.locator("[data-session-facts]").tap();
  await bare.getByRole("button", { name: "Go to thread: Untitled" }).waitFor();
  assert.equal(await bare.locator("[role=dialog] dt").count(), 0);
});

test("desktop: the header says the same and opens the same sheet by keyboard", browserTest, async t => {
  const { open, lead, boxed } = await setup(t);
  const page = await open(lead, { viewport: { width: 1440, height: 900 } });
  const facts = page.locator("[data-session-facts]");
  assert.equal(await facts.innerText(), "Opus 5.6 · this machine");
  assert.ok(await facts.evaluate(button => button.getBoundingClientRect().right <= button.parentElement.getBoundingClientRect().right));
  await page.getByRole("button", { name: "Back to parent " + boxed }).waitFor();
  await facts.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Session details" }).getByText(TASK.split("\n")[0]).waitFor();
});

test("screenshots", { ...browserTest, skip: browserTest.skip || !SHOTS }, async t => {
  const { open, lead } = await setup(t);
  mkdirSync(SHOTS, { recursive: true });
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 412, 1440]) {
    const page = await open(lead, { ...(width < 768 ? phone(width) : { viewport: { width, height: 900 } }), colorScheme });
    await page.screenshot({ path: join(SHOTS, `after-${width}-${colorScheme}.png`), animations: "disabled" });
    await page.locator("[data-session-facts]").click();
    await settled(page.getByRole("dialog", { name: "Session details" }));
    await page.screenshot({ path: join(SHOTS, `after-sheet-${width}-${colorScheme}.png`) });
    await page.close();
  }
  assert.equal(readdirSync(SHOTS).filter(name => name.startsWith("after-")).length, 12);
});
