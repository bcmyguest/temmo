// The agent chat matches the approved mock-up (docs/phone-ui.md "Agent chat"): one name per turn, one flat row per command,
// a quiet operator header, one short composer label and, on a phone, a header with a single menu.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { shown } from "./helpers/projects-fixture.mjs";
import { settled } from "./helpers/settled.mjs";

// Set TEMMO_SHOTS_DIR to keep a picture of the chat at every size and theme.
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const SIZES = [360, 412, 1440];
const LONG = "Make the webhook retry use exponential backoff, cap at 5 tries, and keep the original error in the log so the on-call engineer sees which delivery failed first. Then run the webhook tests and tell me which ones changed.";
const EDIT = { file_path: "src/webhook.ts", old_string: "const wait = 1000;\nretry(wait);", new_string: "const wait = 1000 * 2 ** attempt;\nif (attempt >= 5) throw error;\nretry(wait);" };
const FINAL = "Retries now back off and stop after **5 tries**.\n\n```ts\nconst wait = 1000 * 2 ** attempt;\n```\n\nAll 12 webhook tests pass.";
const HARNESSES = ["claude", "codex", "cursor", "opencode"];

/** Waits for the bus clock's next second, since the chat orders its rows by whole seconds. */
async function nextSecond() {
  const from = Math.floor(Date.now() / 1000);
  while (Math.floor(Date.now() / 1000) <= from) await new Promise(done => setTimeout(done, 25));
}

/** The lead's chat: a long request, narration, an edit and a command, a run of five tools, a subagent, a final reply, a new request, a live command and an open permission. */
async function longChat(t) {
  const fixture = await phoneFixture({ threads: true, peers: HARNESSES.join(",") });
  t.after(() => fixture.close());
  const [lead, child] = fixture.threads[0].sessions;
  fixture.threads[0].title = "Webhook retry with exponential backoff and a five-try cap";
  const say = (address, fields) => {
    const [peer, session] = address.split("#");
    const { message } = buildActivity({ project: fixture.project, peer, session }, peer, fields, new Date().toISOString());
    return fixture.inject(activityTopic(fixture.project), message);
  };
  const tool = (address, name, callId, input, output) => say(address, { type: "tool_result", tool: name, callId, input, output });
  await say(lead, { type: "prompt", input: LONG });
  await nextSecond();
  await say(lead, { type: "text", output: "I will update the retry loop in `webhook.ts`, then run the webhook tests." });
  await tool(lead, "Edit", "e1", EDIT, "ok");
  await tool(lead, "Bash", "c1", { command: "pnpm test webhook" }, "running\n12 tests passed in webhook.test.ts");
  await say(lead, { type: "text", output: "The tests pass. I will check the callers next." });
  for (const [index, name] of ["Read", "Grep", "Read", "Bash", "Read"].entries())
    await tool(lead, name, "f" + index, name === "Bash" ? { command: "git log -5" } : name === "Grep" ? { pattern: "retry(" } : { file_path: `src/caller-${index}.ts` }, "output " + index);
  await nextSecond();
  await say(lead, { type: "text", output: FINAL });
  await say(lead, { type: "stop" });
  await nextSecond();
  await say(lead, { type: "prompt", input: "Good. Open the pull request." });
  await nextSecond();
  await say(lead, { type: "text", output: "Opening it now." });
  await say(lead, { type: "tool_call", tool: "Bash", callId: "live1", input: { command: "git push -u origin webhook-retry" } });
  await say(child, { type: "prompt", input: "Check contrast" });
  await say(child, { type: "text", output: "Both themes pass at 4.5:1." });
  await tool(child, "exec_command", "x1", { command: "npm run contrast" }, "0 failures");
  fixture.inject(fixture.broadcast[0], JSON.stringify({ v: 1, kind: "approval", from: "claude", session: lead.split("#")[1], harness: "claude",
    id: "0123456789ab", tool: "Bash", summary: "pnpm test --filter *webhook*", expiresAt: Date.now() + 600_000 }));
  return { fixture, lead, child };
}

async function openChat(t, fixture, session, width, scheme = "dark") {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 915 }, colorScheme: scheme, isMobile: phone, hasTouch: phone });
  await context.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
  const page = await context.newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: session.split("#")[0], session, tab: "activity" }));
  await page.locator("main article[data-spine]").first().waitFor();
  return page;
}

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };

test("a turn names its agent once, by its short id", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const main = page.locator("main");
  await main.getByText("The tests pass. I will check the callers next.").waitFor();
  const heads = await main.evaluate(node => [...node.querySelectorAll("[data-spine]")].map(row => Boolean(row.querySelector("[data-turn-head]"))));
  assert.ok(heads.length >= 6 && heads[0], "the first row of a turn names the agent");
  const shown = await main.locator("[data-turn-head]").allInnerTexts();
  assert.ok(shown.every(text => text.includes(lead.slice(0, 15)) && !text.includes(lead)), "short ids only: " + shown.join(" | "));
  assert.ok(shown.length < heads.length / 2, `${shown.length} names for ${heads.length} rows`);
});

test("a command is one flat row; a long run folds into one row; an edit shows its counts", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const main = page.locator("main");
  const command = main.getByRole("button", { name: "Ran Bash · pnpm test webhook", exact: true });
  await command.waitFor();
  assert.equal(await main.getByText("pnpm test webhook", { exact: true }).count(), 1, "the command shows once");
  await main.getByText("12 tests passed in webhook.test.ts", { exact: true }).waitFor();
  assert.match(await main.getByRole("button", { name: /^Ran Edit · src\/webhook\.ts/ }).innerText(), /\+\d+\s+−\d+/);
  await command.click();
  assert.equal(await command.getAttribute("aria-expanded"), "true");
  await main.getByText(/^running/).first().waitFor();
  const folded = main.getByRole("button", { name: /^Ran 5 tools · Read, Grep, Bash/ });
  assert.equal(await folded.getAttribute("aria-expanded"), "false");
  assert.equal(await main.getByRole("button", { name: /^Ran Grep/ }).count(), 0);
  await folded.click();
  await main.getByRole("button", { name: /^Ran Grep/ }).waitFor();
});

test("the operator's message is a time above a bubble at the right edge", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const message = page.locator("main [data-message-id]").filter({ hasText: "Good. Open the pull request." });
  await message.waitFor();
  assert.equal(await message.locator('[data-slot="avatar"]').count(), 0, "no badge column");
  assert.equal(await message.getByText(/→/).count(), 0, "no address: the message went to the open agent");
  const [bubble, column] = [await message.locator(".bubble").boundingBox(), await message.boundingBox()];
  assert.ok(Math.abs(bubble.x + bubble.width - column.x - column.width) < 1, "the bubble ends at the column's edge");
});

test("a permission shows its command literally, in the code font", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const command = page.locator('main [data-surface="approval-0123456789ab"] pre');
  assert.equal(await command.innerText(), "pnpm test --filter *webhook*");
  assert.match(await command.evaluate(node => getComputedStyle(node).fontFamily), /mono/i);
});

test("a phone's chat header holds a title, a subtitle with the project's button and one menu with the rest", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 360);
  const header = page.locator("main > header");
  const names = await header.getByRole("button").evaluateAll(nodes => nodes.filter(node => node.offsetParent).map(node => node.getAttribute("aria-label")));
  assert.deepEqual(names.map(name => name.replace(/\d+/, "N").split(/[ :]/).slice(0, 2).join(" ")), ["Back, N", "Switch agent", "decision-first ", "Open the", "Session actions"]);
  assert.ok(await header.evaluate(node => node.scrollWidth <= node.clientWidth), "the header fits");
  await header.getByRole("button", { name: "Session actions for " + lead }).tap();
  for (const name of ["New thread", "Add agent to this thread", "Open panel"]) await page.getByRole("menuitem", { name, exact: true }).waitFor();
  await page.getByRole("menuitem", { name: "Open panel", exact: true }).tap();
  await page.getByRole("dialog", { name: "Thread panel" }).waitFor();
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Thread panel" }).waitFor({ state: "hidden" });
});

test("the composer's controls stay named and reachable by touch", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 360);
  const form = page.locator("form:has(#composer)");
  for (const name of ["Attach image", "Mention", "Actions: slash commands for this session", "Send now", /^Send · /]) {
    const box = await form.getByRole("button", { name, exact: typeof name === "string" }).boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `${name} is ${box.width}x${box.height}`);
  }
});

test("the chat fits every size, theme and harness", browserTest, async t => {
  const { fixture, lead, child } = await longChat(t);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  for (const width of SIZES) for (const scheme of ["dark", "light"]) for (const [name, session] of [["claude", lead], ["codex", child]]) {
    const page = await openChat(t, fixture, session, width, scheme);
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, `no sideways scroll at ${width}`);
    if (!SHOTS) continue;
    await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.png`), animations: "disabled" });
    await page.locator("main article[data-spine]").first().evaluate(node => node.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: join(SHOTS, `${name}-top-${width}-${scheme}.png`), animations: "disabled" });
  }
});

test("a phone's chat keeps the bottom bar under its composer; its menu reaches the bar's sections and Back retraces the steps", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const header = page.locator("main > header");
  const bar = page.getByRole("navigation", { name: "Sections" });
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const back = header.getByRole("button", { name: /^Back, \d+ waiting on you$/ });
  assert.equal(await bar.getByRole("button").count(), 4, "a session chat has the bar");
  const waiting = Number((await back.getAttribute("aria-label")).match(/\d+/)[0]);
  const box = await page.locator("form:has(#composer)").boundingBox();
  const pages = await page.getByRole("navigation", { name: "Pages of " + fixture.project }).boundingBox();
  assert.ok(box.y + box.height <= pages.y && box.y + box.height > pages.y - 24, "the composer sits right above the project's pages");

  // Opened from a link, the chat has Home under it; the count on the arrow is Home's own.
  await back.tap();
  await page.waitForFunction(() => location.hash === "#home");
  await bar.getByRole("button", { name: `Decisions, ${waiting} waiting on you` }).waitFor();

  // A chat opened from its project's page returns to that page.
  await page.getByRole("navigation", { name: "Switch project" }).locator(`[data-project-chip="${fixture.project}"]`).tap();
  const list = page.locator('aside[aria-label="Projects and threads"]');
  await list.waitFor();
  assert.equal(await bar.count(), 1, "the list keeps the bar");
  await list.getByRole("button", { name: "Project chat", exact: true }).tap();
  await composer.waitFor();
  assert.equal(await bar.count(), 1, "a project chat has the bar");
  await back.tap();
  await list.waitFor();
  await page.goBack();
  await list.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => location.hash), "#home");

  // The menu's sections, each two taps from the chat.
  const open = async name => {
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
    await header.getByRole("button", { name: "Chat actions" }).tap();
    await page.getByRole("menuitem", { name }).tap();
  };
  await open(/^Decisions/);
  await page.getByRole("region", { name: "Decisions", exact: true }).waitFor();
  await page.goBack();
  await composer.waitFor();
  await open("Tasks");
  await page.getByRole("heading", { name: fixture.project, exact: true, level: 1 }).waitFor();
  await shown(page, "Tasks");
  await open("PRs");
  await page.waitForFunction(() => location.hash.includes("level=pull-requests"));
  await open("Threads");
  await list.waitFor();
  await page.goBack();
  await composer.waitFor();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
  await header.getByRole("button", { name: "Chat actions" }).tap();
  const settings = page.getByRole("menuitem", { name: "Settings", exact: true });
  await settled(settings);
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Chat actions", "focus returns to the menu that opened it");
  await open("Settings");
  await page.locator('[data-settings-section="previews"]').tap();
  await page.getByRole("switch", { name: "Dev server previews" }).waitFor();
});

test("the first Back closes a chat's Diff sheet and the second leaves the chat", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const sheet = page.getByRole("dialog", { name: "Thread panel" });
  const header = page.locator("main > header");
  // Home folds waiting sessions into one row; the project's sessions keep their cards.
  const sessions = "#" + new URLSearchParams({ project: fixture.project, level: "session" });
  await page.goto(fixture.url + "/" + sessions);
  await page.locator(`[data-session="${lead}"]`).getByRole("button", { name: /^Open / }).first().tap();
  await sheet.getByRole("tab", { name: "Diff", selected: true }).waitFor();
  await page.goBack();
  await sheet.waitFor({ state: "hidden" });
  for (const part of [header, header.getByRole("button", { name: /^Back/ }), page.getByRole("textbox", { name: "Message", exact: true })])
    assert.ok(await part.isVisible(), "the chat shows its header, arrow and composer");
  // Closing the sheet by its own control is the same step back.
  await header.getByRole("button", { name: "Session actions for " + lead }).tap();
  await page.getByRole("menuitem", { name: "Open panel", exact: true }).tap();
  await sheet.getByRole("tab", { name: "PR" }).tap();
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  await header.getByRole("button", { name: /^Back/ }).tap();
  await page.waitForFunction(hash => location.hash === hash, sessions);
});

test("New thread on a project's page leaves no empty Back step", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  const header = page.locator("main > header");
  await page.goto(fixture.url + "/#home");
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
  await page.getByRole("button", { name: "Chat actions" }).tap();
  await page.getByRole("menuitem", { name: "Threads", exact: true }).tap();
  await header.getByRole("button", { name: "New thread in " + fixture.project }).tap();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).waitFor();
  await page.goBack();
  await page.waitForFunction(() => location.hash.includes("level=threads"));
  await page.goBack();
  await page.waitForFunction(() => location.hash.includes("level=project"));
  await page.goBack();
  await page.waitForFunction(() => location.hash === "#home");
});

test("closing the panel is one step back in a browser without the Navigation API", browserTest, async t => {
  const { fixture, lead } = await longChat(t);
  const page = await openChat(t, fixture, lead, 412);
  await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
  await page.goto(fixture.url + "/?again#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: lead, tab: "activity" }));
  await page.getByRole("button", { name: "Session actions for " + lead }).tap();
  await page.getByRole("menuitem", { name: "Open panel", exact: true }).tap();
  const sheet = page.getByRole("dialog", { name: "Thread panel" });
  await sheet.waitFor();
  assert.equal(await page.evaluate(() => window.navigation), undefined);
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  await page.goBack();
  await page.waitForFunction(() => location.hash === "#home");
});

/** What is wrong in a header: controls that overlap or leave it, and a title too narrow to read. */
function headerFaults(header) {
  return header.evaluate(node => {
    const edge = node.getBoundingClientRect();
    const items = [...node.querySelectorAll("button, select, h1, h1 ~ *, [data-away-reason]")].filter(item => item.checkVisibility({ visibilityProperty: true }))
      .map(item => [item.getAttribute("aria-label") || item.textContent, item.getBoundingClientRect()]).filter(([, box]) => box.width > 0);
    const faults = items.filter(([, box]) => box.left < edge.left || box.right > edge.right).map(([name]) => name + " leaves the header");
    items.forEach(([name, a], index) => items.slice(index + 1).forEach(([other, b]) => {
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) faults.push(`${name} covers ${other}`);
    }));
    const title = node.querySelector("h1").getBoundingClientRect().width;
    return title < 72 ? [...faults, `the title is ${Math.round(title)} px wide`] : faults;
  });
}

test("a wide screen's header fits its own column with the panel open and closed", browserTest, async t => {
  const { fixture, lead, child } = await longChat(t);
  const page = await openChat(t, fixture, lead, 1440);
  const header = page.locator("main > header");
  const faults = [];
  const target = (session, open) => fixture.url + "/#" + new URLSearchParams(session
    ? { project: fixture.project, level: "session", harness: session.split("#")[0], session, tab: open ? "diff" : "activity" }
    : { project: fixture.project, level: "project" });
  const away = page.locator("main > header [data-away-control]"), menuitem = name => page.getByRole("menuitem", { name });
  for (const state of ["off", "on"]) {
    if (state === "on") {
      await page.setViewportSize({ width: 1440, height: 800 });
      await away.click();
      await page.getByRole("menuitemradio", { name: /Hold away/ }).click();
      await page.keyboard.press("Escape");
      await header.getByRole("button", { name: `Session actions for ${child}, away on`, exact: true }).waitFor();
    }
    for (const session of [lead, child]) for (const width of [768, 1024, 1280]) for (const open of [true, false]) {
      const running = session === child;
      const at = `${width} px, panel ${open ? "open" : "closed"}${running ? ", turn running" : ""}, away ${state}`;
      await page.setViewportSize({ width, height: 800 });
      await page.goto(target(session, open));
      await page.getByRole("complementary", { name: "Thread panel" }).waitFor({ state: open ? "visible" : "detached" });
      await header.getByRole("button", { name: "Session actions for " + session }).waitFor();
      if (running) await header.getByRole("button", { name: "Stop " + session }).waitFor();
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `header-${width}-${open ? "open" : "closed"}${running ? "-running" : ""}${state === "on" ? "-away" : ""}.png`), clip: { x: 0, y: 0, width, height: 240 } }); }
      faults.push(...(await headerFaults(header)).map(fault => `${at}: ${fault}`));
      const narrowest = width === 768 && open;
      if (await away.isVisible() !== (!narrowest && (state === "on" || width >= 1024 && !open))) faults.push(`${at}: Away is in the wrong place`);
      assert.equal(await header.locator("[data-away-mark]").isVisible(), narrowest && state === "on", at + ": the dot");
    }
  }
  await page.goto(target("", false));
  await header.getByRole("button", { name: "Open tasks" }).click();
  for (const width of [768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `header-${width}-project-tasks.png`), clip: { x: 0, y: 0, width, height: 240 } });
    faults.push(...(await headerFaults(header)).map(fault => `${width} px, project chat with tasks: ${fault}`));
  }
  assert.deepEqual(faults, []);
  const actions = header.getByRole("button", { name: "Session actions for " + lead });
  const focused = () => page.waitForFunction(name => document.activeElement?.getAttribute("aria-label")?.startsWith(name), "Session actions for " + lead);
  await page.setViewportSize({ width: 768, height: 800 });
  await page.goto(target(lead, true));
  await actions.click();
  await menuitem(/^Away/).click();
  const choice = page.getByRole("menuitemradio", { name: /Hold away/ });
  await choice.waitFor();
  const box = await choice.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 768 && box.y < 300, "the Away menu opens by the header");
  await page.keyboard.press("Escape");
  await focused();
  await page.setViewportSize({ width: 1024, height: 800 });
  await actions.click();
  for (const name of ["Add agent to this thread", "Close panel"]) await page.getByRole("menuitem", { name, exact: true }).waitFor();
  await page.getByRole("menuitem", { name: "Context", exact: true }).click();
  await page.getByRole("dialog", { name: "Context" }).waitFor();
  await page.keyboard.press("Escape");
  await focused();
});
