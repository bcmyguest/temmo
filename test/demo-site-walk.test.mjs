// Walks the built demo as a stranger would: every thread, session chat, panel tab and project page, and every action.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { productionDistDir } from "../lib/ui-build-output.ts";
import { SECTION_IDS } from "../web/lib/settings-sections.js";
import { COMPARED } from "../scripts/demo-site/comparison.mjs";
import { CLOSED, CONVERSATIONS, PANEL_TABS, PROJECTS } from "../scripts/demo-site/conversations.mjs";
import { serveDemo, watchedPage } from "./helpers/demo-site.mjs";
import { openProjectMenu } from "./helpers/project-menu.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WEB = join(ROOT, "web");
const built = existsSync(join(WEB, productionDistDir(WEB), "BUILD_ID"));
const skip = process.env.TEMMO_BROWSER_TEST !== "1" ? "set TEMMO_BROWSER_TEST=1" : !built && "no production build of web/: run npm run build first";
// Serves an existing build instead of building again; used to show the tests fail on an older build.
const EXISTING = process.env.TEMMO_DEMO_DIR;
const HARNESSES = ["claude", "codex", "cursor", "opencode"];
const LEVELS = ["factory", "tasks", "pull-requests", "threads", "patterns", "compactions", "session"];
const WAIT = { timeout: 15_000 };
const BAD = /Loading\b[^\n]*|Not in the demo|not in the demo|Not recorded/;
const NOTICE = "This is a demo. Nothing is sent.";
const SIZES = [{ width: 390, height: 844 }, { width: 1280, height: 900 }];
// Text each Settings group shows once its data is there.
const SETTINGS = {
  notifications: ["Phone alerts", "This device"], appearance: ["Theme"], agents: ["Fallback models", "When a usage limit hits", "Factory runs at once"], "pull-requests": ["Auto-merge"],
  previews: ["Previews"], scheduled: ["nightly-tests", "link-check"], lessons: ["360 px"], closed: ["Reopen " + CLOSED], account: ["Signed in as harbor-demo", "Sign out"],
};
// A project's own entries that open a page, and the level each opens.
const PROJECT_PAGES = { "Project chat": "project", Teams: "patterns", "All sessions": "session", History: "compactions" };

describe("a walk through the built demo", { skip, timeout: 1_500_000 }, () => {
  let demo;
  let browser;
  before(async () => {
    let out = EXISTING;
    if (!out) {
      out = join(tempDir(fileEnd, "temmo-demo-walk-"), "demo");
      await run(process.execPath, [join(ROOT, "scripts/demo-site/build.mjs"), out], { cwd: ROOT, timeout: 900_000, env: process.env });
    }
    demo = await serveDemo(out);
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  });
  after(async () => {
    await browser?.close();
    demo?.close();
  });

  const open = async (page, hash) => {
    await page.goto("about:blank");
    await page.goto(demo.base + hash, { waitUntil: "load" });
  };
  const threadHash = ({ project, id }) => `#project=${project}&level=thread&thread=${id}`;
  const sheets = page => page.locator('[role="dialog"]:visible');
  /** Waits for loading lines to go, then requires no missing recording, red alert or sideways scroll. */
  async function assertSettled(page, label) {
    const body = page.locator("body");
    // Settled means no loading line for half a second: a page can show one just after its first paint.
    await page.waitForFunction(() => {
      if (/Loading\b/.test(document.body.innerText)) window.lastLoading = performance.now();
      return performance.now() - (window.lastLoading ??= performance.now()) > 500;
    }, null, WAIT).catch(() => {});
    assert.equal((await body.innerText()).match(BAD)?.[0], undefined, `${label} is not loaded`);
    assert.deepEqual(await page.locator('[role="alert"].text-destructive:visible').allInnerTexts(), [], `${label} shows an error`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${label} overflows`);
  }
  /** Opens a thread, then the chat its session chip opens. */
  async function openChat(page, conversation, name) {
    await open(page, threadHash(conversation));
    await page.getByText(conversation.first).first().waitFor(WAIT);
    await page.locator("button:not([data-tool-row]):visible", { hasText: name }).first().click();
    await page.waitForFunction(() => location.hash.includes("level=session"), null, WAIT);
  }

  for (const conversation of CONVERSATIONS) {
    test(`the thread ${conversation.title} and its chats read as conversations at 390 px`, { timeout: 300_000 }, async () => {
      const page = await watchedPage(browser, demo.base);
      await open(page, threadHash(conversation));
      await page.getByText(conversation.first).first().waitFor(WAIT);
      await page.getByText(conversation.reply).first().waitFor(WAIT);
      await assertSettled(page, conversation.title);
      for (const [name, text] of conversation.sessions) {
        const label = `${conversation.title}, ${name}`;
        await openChat(page, conversation, name);
        await page.getByText(text).first().waitFor(WAIT);
        assert.equal(await sheets(page).count(), 0, `${label}: a sheet covers the chat on first open`);
        assert.ok(await page.locator("[data-tool-row]").count() > 0, `${label}: the chat shows the agent's tool steps`);
        await assertSettled(page, label);
        await page.locator('[aria-label^="Session actions for"]:visible').first().click();
        await page.getByRole("menuitem", { name: "Open panel" }).click();
        for (const tab of PANEL_TABS) {
          await page.getByRole("tab", { name: tab, exact: true }).click();
          await assertSettled(page, `${label}, ${tab}`);
        }
      }
      assert.deepEqual(page.problems, []);
      await page.close();
    });
  }

  for (const size of SIZES) test(`the overview pages and every project page load at ${size.width} px, and the four harness logos show`, { timeout: 600_000 }, async () => {
    const page = await watchedPage(browser, demo.base, size);
    const hashes = ["#home", "#inbox", "#progress", "#level=projects", "#level=pull-requests", ...PROJECTS.flatMap(project => [`#project=${project}`, ...LEVELS.map(level => `#level=${level}&project=${project}`)])];
    for (const hash of hashes) {
      await open(page, hash);
      await page.locator("#demo-banner").waitFor(WAIT);
      await assertSettled(page, hash);
    }
    await open(page, "#progress");
    await page.getByText("Checkout: deliveries stop after five tries").first().waitFor(WAIT);
    await open(page, "#level=threads");
    await page.getByText(CONVERSATIONS[0].title).first().waitFor(WAIT);
    for (const peer of HARNESSES) assert.ok(await page.locator(`svg[role="img"][aria-label="${peer}"]`).count() > 0, `the ${peer} logo shows`);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("the Factory page shows a merge question, two working tasks, what is next and what landed", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    await open(page, "#level=factory&project=harbor-web");
    await page.getByRole("region", { name: "Needs you" }).getByText("Merge #41").first().waitFor(WAIT);
    assert.ok(await page.getByRole("region", { name: "Working now" }).locator("article").count() >= 2, "two tasks are being worked on");
    assert.ok(await page.getByRole("region", { name: "Up next" }).getByRole("listitem").count() > 0, "tasks are up next");
    assert.ok(await page.getByRole("region", { name: "Landed today" }).getByRole("listitem").count() > 0, "tasks landed today");
    assert.equal(await page.getByText("merged PRs are not read yet").count(), 0, "the landed count includes merged pull requests");
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("the desktop sidebar lists each thread once, under its own project", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base, { width: 1280, height: 900 });
    await open(page, "#home");
    const recent = page.locator('[data-slot="sidebar"], aside, nav').filter({ hasText: CONVERSATIONS[0].title }).first();
    await recent.waitFor(WAIT);
    for (const { title } of CONVERSATIONS) assert.equal(await recent.getByText(title, { exact: true }).count(), 1, `${title} is listed once`);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("a reviewed task opens its diff at 390 px", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    for (const [project, task, file] of [["harbor-web", "settings-save", "page.css"], ["harbor-api", "invoice-columns", "csv.ts"]]) {
      await open(page, `#project=${project}&level=tasks&task=${task}`);
      await page.getByRole("button", { name: "View the diff" }).first().click(WAIT);
      await page.locator("summary", { hasText: file }).first().waitFor(WAIT);
      await assertSettled(page, task);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  for (const size of SIZES) test(`every Settings group and its search hold sample data at ${size.width} px`, { timeout: 300_000 }, async () => {
    const page = await watchedPage(browser, demo.base, size);
    await open(page, "#level=settings");
    await page.locator("[data-settings-group]").first().waitFor(WAIT);
    await assertSettled(page, "Settings");
    assert.deepEqual(await page.locator("[data-settings-group]").evaluateAll(groups => groups.map(group => group.dataset.settingsGroup)), SECTION_IDS, "every group is on the page");
    for (const id of SECTION_IDS) {
      await open(page, "#level=settings&section=" + id);
      const group = page.locator(`[data-settings-group="${id}"]`);
      for (const text of SETTINGS[id]) await group.getByText(text).and(page.locator(":visible")).first().waitFor(WAIT);
      await assertSettled(page, "Settings, " + id);
    }
    for (const [project, text] of [["harbor-api", "Compare seconds"], ["harbor-web", "360 px"]]) {
      await open(page, "#level=settings&section=lessons");
      await page.getByRole("combobox", { name: "Project" }).selectOption(project, WAIT);
      await page.getByText(text).first().waitFor(WAIT);
      await assertSettled(page, "Lessons, " + project);
    }
    await open(page, "#level=settings");
    await page.getByRole("searchbox", { name: "Search settings" }).fill("logout");
    await page.getByRole("button", { name: "Sign out" }).waitFor(WAIT);
    assert.equal(await page.locator("[data-settings-group]:visible").count(), 1, "the search leaves one group");
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  for (const size of SIZES) test(`every entry of a project's More menu, and Open a repo, hold sample data at ${size.width} px`, { timeout: 300_000 }, async () => {
    const page = await watchedPage(browser, demo.base, size);
    for (const project of PROJECTS) {
      for (const [entry, level] of Object.entries(PROJECT_PAGES)) {
        await open(page, `#project=${project}&level=tasks`);
        await openProjectMenu(page, project);
        await page.getByRole("menuitem", { name: new RegExp(`^${entry}`) }).click(WAIT);
        await page.waitForFunction(want => location.hash.includes("project=" + want.project) && (new URLSearchParams(location.hash.slice(1)).get("level") || "project") === want.level, { project, level }, WAIT);
        await assertSettled(page, `${project}, ${entry}`);
      }
      await open(page, `#project=${project}&level=tasks`);
      await openProjectMenu(page, project);
      await page.getByRole("menuitem", { name: "Project info", exact: true }).click(WAIT);
      await page.getByRole("dialog").getByText("example/" + project).first().waitFor(WAIT);
      await assertSettled(page, project + ", Project info");
    }
    await open(page, size.width < 768 ? "#level=projects" : "#home");
    await page.getByRole("button", { name: "Open a repo" }).and(page.locator(":visible")).first().click(WAIT);
    await page.getByRole("dialog").getByText("example/harbor-docs").first().waitFor(WAIT);
    await assertSettled(page, "Open a repo");
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("the new-session panel lists the sample models of both projects at 390 px", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    for (const project of ["harbor-web", "harbor-api"]) {
      await open(page, `#project=${project}`);
      await page.getByRole("button", { name: /^New (session|thread)/ }).first().click(WAIT);
      const panel = page.locator('section[aria-label="New session"]');
      await panel.getByRole("button", { name: /opus.5.5/i }).click(WAIT);
      await page.getByRole("option", { name: /gpt-5\.5-codex/ }).first().waitFor(WAIT);
      assert.equal(await page.getByText("Models are still loading.").count(), 0, `${project} has its models`);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("New thread at 390 px offers the sample agents and the sandbox, and sending opens a sample thread and says no agent starts", { timeout: 180_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    for (const project of PROJECTS) {
      await open(page, `#project=${project}`);
      await page.getByRole("button", { name: /^New (session|thread)/ }).first().click(WAIT);
      const panel = page.locator('section[aria-label="New session"]');
      await panel.getByText("OpenShell", { exact: true }).first().waitFor(WAIT);
      assert.equal(await page.getByText("No harness is installed").count(), 0, `${project} has startable agents`);
      await assertSettled(page, `${project}, New thread`);
      const box = panel.getByRole("textbox").first();
      await box.fill("Make the footer links larger");
      await panel.getByRole("button", { name: "Start session" }).click(WAIT);
      await page.waitForFunction(want => location.hash.includes("project=" + want) && /level=(thread|session)/.test(location.hash), project, WAIT);
      await page.locator("#demo-banner", { hasText: "no agent starts" }).waitFor(WAIT);
      await assertSettled(page, `${project}, the sample thread`);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("Start 2 agents opens the sample comparison, and Keep says nothing changes", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    await open(page, "#project=harbor-web");
    await page.getByRole("button", { name: /^New (session|thread)/ }).first().click(WAIT);
    const panel = page.locator('section[aria-label="New session"]');
    await panel.getByRole("button", { name: "Add another agent" }).click(WAIT);
    await panel.getByRole("textbox").first().fill("Make the footer links larger");
    await panel.getByRole("button", { name: "Start 2 agents" }).click(WAIT);
    await page.waitForFunction(id => location.hash.includes("thread=" + id), COMPARED, WAIT);
    await page.locator("#demo-banner", { hasText: "no agent starts" }).waitFor(WAIT);
    await page.getByRole("button", { name: "Compare", exact: true }).first().click(WAIT);
    await page.getByRole("button", { name: /^Keep / }).first().click(WAIT);
    await page.getByRole("button", { name: /^Yes, keep / }).click(WAIT);
    await page.getByText("This is a demo. Nothing changes.").first().waitFor(WAIT);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("Home marks the comparison unread at 390 px", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    await open(page, "#home");
    await page.getByText(CONVERSATIONS.find(({ id }) => id === COMPARED).title).first().waitFor(WAIT);
    await page.getByRole("button", { name: "3 unread" }).waitFor(WAIT);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  for (const size of SIZES) test(`the finished comparison shows its checks, review and choice at ${size.width} px`, { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base, size);
    await open(page, threadHash(CONVERSATIONS.find(({ id }) => id === COMPARED)) + "&tab=compare");
    await page.getByText("Show each check").and(page.locator(":visible")).first().click(WAIT);
    for (const text of ["npm run lint", "Sold out", "handles a product that is sold out"]) await page.getByText(text).and(page.locator(":visible")).first().waitFor(WAIT);
    await assertSettled(page, "the comparison");
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("the pull request that Decisions offers to merge does not read as not ready", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    await open(page, "#level=pull-requests&project=harbor-web");
    await page.getByText("#41").first().waitFor(WAIT);
    await assertSettled(page, "Pull requests");
    assert.equal(await page.getByText(/^Not ready/).count(), 0);
    await page.close();
  });

  test("a side sheet starts below the demo banner on a desktop", { timeout: 120_000 }, async () => {
    const page = await watchedPage(browser, demo.base, { width: 1280, height: 900 });
    await open(page, "#home");
    await page.getByRole("button", { name: "Open a repo" }).and(page.locator(":visible")).first().click(WAIT);
    const heading = page.getByRole("dialog").getByRole("heading", { name: "Open a repo", exact: true });
    await heading.waitFor(WAIT);
    const banner = await page.locator("#demo-banner").boundingBox();
    assert.ok((await heading.boundingBox()).y >= banner.y + banner.height, "the sheet's title is not under the banner");
    await page.close();
  });

  test("Allow, Deny, Answer, Approve and land, and Send say plainly that nothing is sent", { timeout: 300_000 }, async () => {
    const page = await watchedPage(browser, demo.base);
    const chat = `#project=${CONVERSATIONS[0].project}&level=thread&thread=${CONVERSATIONS[0].id}`;
    const press = name => page.getByRole("button", { name, exact: true }).and(page.locator(":enabled")).first().click(WAIT);
    const actions = {
      Allow: ["#inbox", () => press("Allow")],
      Deny: ["#inbox", () => press("Deny")],
      Answer: ["#inbox", async () => { await page.getByText("Start free").first().click(); await press("Answer"); }],
      "Approve and land": ["#level=pull-requests&project=harbor-api", () => press("Approve and land")],
      Send: [chat, async () => { await page.locator("#composer").fill("Thanks, that looks right."); await page.getByRole("button", { name: /^Send ·/ }).click(); }],
    };
    for (const [name, [hash, act]] of Object.entries(actions)) {
      await open(page, hash);
      await act();
      await page.locator("#demo-banner", { hasText: NOTICE }).waitFor(WAIT);
      await assertSettled(page, name);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  });
});
