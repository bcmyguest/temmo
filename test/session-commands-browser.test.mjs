// The composer's "/" list shows the open session's own commands, and Enter runs a typed one as a command.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
const COMMANDS = [
  { name: "usage", summary: "Show plan usage limits" },
  { name: "context", summary: "Show what fills the context window" },
  { name: "temmo:land", summary: "Land a finished branch: push it, open a PR with proof", args: "[pr]" },
];

test("a session's own commands are listed, and a typed one runs", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const ran = [];
  await page.route("**/api/commands", route => route.fulfill({ json: { commands: COMMANDS } }));
  await page.route("**/api/command", route => { ran.push(route.request().postDataJSON().command); return route.fulfill({ json: { status: "succeeded", detail: "Sent /temmo:land." } }); });
  const [lead] = fixture.threads[0].sessions;
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(lead)}`);
  const box = page.locator("main textarea").last();
  await box.fill("/");
  await page.getByText("/temmo:land").waitFor();
  if (process.env.TEMMO_SHOT) {
    mkdirSync(process.env.TEMMO_SHOT, { recursive: true });
    await page.screenshot({ path: join(process.env.TEMMO_SHOT, "session-commands.png") });
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll");
  await box.fill("/temmo:land 525");
  await box.press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll("main textarea")].at(-1).value === "");
  assert.deepEqual(ran, ["/temmo:land 525"]);
});
