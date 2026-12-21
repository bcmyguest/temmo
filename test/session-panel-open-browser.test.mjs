// Opening a threaded session lands on the Diff panel, on phone and desktop, in one navigation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { selectionHash } from "../web/lib/selection.js";
import { openSessionRoute, threadForSession } from "../web/lib/session-panel-route.js";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

async function open(t, width) {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 844 } });
  return { fixture, page, browser };
}

async function expectDiffPanel(page, wide) {
  if (wide) {
    const panel = page.getByRole("complementary", { name: "Thread panel" });
    await panel.getByRole("tab", { name: "Diff", selected: true }).waitFor();
    return;
  }
  await page.getByRole("button", { name: "Switch agent" }).waitFor();
  const sheet = page.getByRole("dialog", { name: "Thread panel" });
  await sheet.getByRole("tab", { name: "Diff", selected: true }).waitFor();
}

test("a session card tap opens the Diff tab on a phone", browserTest, async t => {
  const { fixture, page } = await open(t, 390);
  const lead = fixture.threads[0].sessions[0];
  await page.goto(fixture.url + "/#" + selectionHash({ project: fixture.project, level: "session" }));
  await page.locator(`li[data-session="${lead}"] button`).first().click();
  await expectDiffPanel(page, false);
});

test("sidebar session tap opens the Diff column on a wide screen", browserTest, async t => {
  const { fixture, page } = await open(t, 1440);
  const lead = fixture.threads[0].sessions[0];
  await page.goto(fixture.url + "/#" + selectionHash({ project: fixture.project, level: "project" }));
  await page.locator(`[data-session="${lead}"]`).click();
  await expectDiffPanel(page, true);
});

test("switching sidebar sessions from chat opens Diff", browserTest, async t => {
  const { fixture, page } = await open(t, 1440);
  const lead = fixture.threads[0].sessions[0];
  const child = fixture.threads[0].sessions[1];
  await page.goto(fixture.url + "/#" + selectionHash({ project: fixture.project, level: "session", harness: "claude", session: lead, tab: "activity" }));
  await page.locator(`[data-session="${child}"]`).click();
  await expectDiffPanel(page, true);
});

test("a deep link hash still opens the Diff tab without a second panel tap", browserTest, async t => {
  const { fixture, page } = await open(t, 390);
  const lead = fixture.threads[0].sessions[0];
  const thread = threadForSession(fixture.threads, lead);
  const hash = selectionHash(openSessionRoute({ project: fixture.project, harness: "claude", session: lead, thread }));
  assert.equal(hash.includes("tab=diff"), true);
  await page.goto(fixture.url + "/#" + hash);
  await expectDiffPanel(page, false);
});
