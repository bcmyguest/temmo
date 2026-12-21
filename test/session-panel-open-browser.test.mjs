// Opening a threaded session lands on the Diff panel, on phone and desktop, in one navigation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { selectionHash } from "../web/lib/selection.js";
import { openSessionRoute, threadForSession } from "../web/lib/session-panel-route.js";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

async function open(t, width) {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 844 } });
  return { fixture, page, browser };
}

test("a threaded session opens on the Diff tab without a second panel tap", browserTest, async t => {
  const { fixture, page } = await open(t, 390);
  const lead = fixture.threads[0].sessions[0];
  const thread = threadForSession(fixture.threads, lead);
  const hash = selectionHash(openSessionRoute({ project: fixture.project, harness: "claude", session: lead, thread }));
  assert.equal(hash.includes("tab=diff"), true);
  await page.goto(fixture.url + "/#" + hash);
  await page.getByRole("button", { name: "Switch agent" }).waitFor();
  const sheet = page.getByRole("dialog", { name: "Thread panel" });
  await sheet.getByRole("tab", { name: "Diff", selected: true }).waitFor();
});

test("the same hash opens the Diff column on a wide screen", browserTest, async t => {
  const { fixture, page } = await open(t, 1440);
  const lead = fixture.threads[0].sessions[0];
  const thread = threadForSession(fixture.threads, lead);
  const hash = selectionHash(openSessionRoute({ project: fixture.project, harness: "claude", session: lead, thread }));
  await page.goto(fixture.url + "/#" + hash);
  const panel = page.getByRole("complementary", { name: "Thread panel" });
  await panel.getByRole("tab", { name: "Diff", selected: true }).waitFor();
});
