// The session panel's Diff tab follows the session (web/app/session-diff.tsx): an edit in the activity feed marks the
// shown diff out of date and refetches it, and Refresh reads the worktree on demand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic } from "../lib/config.ts";
import { SIDEBAR_CSS, diffWorktree } from "../tools/diff-fixture.mjs";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

test("the Diff tab refreshes on the session's edit, says when it is out of date, and Refresh rereads", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true });
  t.after(() => fixture.close());
  const thread = fixture.threads.find(item => item.id === "th_00000000000000a1");
  const writeTree = diffWorktree(thread);
  const [lead] = thread.sessions;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(lead)}&tab=diff`);
  const panel = page.getByRole("complementary", { name: "Thread panel" });
  const state = panel.locator("[data-diff-state]");
  await panel.getByText("width: 18rem;").first().waitFor();
  await panel.getByText(/2 files changed against main at [0-9a-f]{7}/).waitFor();
  assert.equal(await state.getAttribute("data-diff-state"), "current");

  // The session edits a file: the tab first says the diff is out of date, then shows the edit.
  writeTree("sidebar.css", SIDEBAR_CSS.replace("}", "  gap: 0.5rem;\n}"));
  const cfg = { project: fixture.project, peer: "claude", session: lead.split("#")[1] };
  fixture.inject(activityTopic(fixture.project), buildActivity(cfg, "claude", { type: "tool_result", tool: "Edit", callId: "edit-1", input: { file_path: "sidebar.css" }, output: "updated" }, new Date().toISOString()).message);
  await page.waitForFunction(() => ["stale", "refreshing"].includes(document.querySelector("[data-diff-state]")?.getAttribute("data-diff-state") || ""));
  await panel.getByText("gap: 0.5rem;").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-diff-state]")?.getAttribute("data-diff-state") === "current");

  // A change the activity feed never saw shows after Refresh.
  writeTree("sidebar.css", SIDEBAR_CSS.replace("}", "  gap: 1rem;\n}"));
  await panel.getByRole("button", { name: "Refresh" }).click();
  await panel.getByText("gap: 1rem;").first().waitFor();
});
