// The Diff tab offers Create PR only while the thread has no pull request that is open or merged; else it links to that one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { diffWorktree } from "../tools/diff-fixture.mjs";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { SIZES } from "./helpers/compare-world.mjs";

const skip = process.env.TEMMO_BROWSER_TEST !== "1";
const pr = (number, state) => ({ id: number, number, url: "https://github.com/o/r/pull/" + number, state, head: "feat/x", base: "main" });
// [the thread's pull requests, the link the tab shows, or null for the button]
const CASES = [
  [[], null],
  [[pr(3, "closed")], null],
  [[pr(3, "closed"), pr(4, "merged")], ["PR #4 is merged", 4]],
  [[pr(4, "merged"), pr(5, "open")], ["PR #5 is open", 5]],
];

for (const [prs, link] of CASES) test(`${prs.map(item => item.state).join(" and ") || "no"} pull request shows ${link ? link[0] : "Create PR"}`, { skip, timeout: 60_000 }, async (t) => {
  const fixture = await phoneFixture({ threads: true });
  t.after(() => fixture.close());
  const thread = fixture.threads.find(item => item.id === "th_00000000000000a1");
  diffWorktree(thread);
  thread.prs = prs;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage(SIZES[0][1]);
  const session = thread.sessions[0];
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(session)}&tab=diff`);
  await page.locator("[data-diff-state=current]").waitFor();
  const button = page.getByRole("button", { name: "Create PR" });
  if (link) {
    const shown = page.locator("[data-thread-pr]").getByRole("link", { name: link[0] });
    await shown.waitFor();
    assert.equal(await shown.getAttribute("href"), "https://github.com/o/r/pull/" + link[1]);
    assert.ok((await shown.boundingBox()).height >= 44, "a thumb can hit it");
    assert.equal(await button.count(), 0);
  } else await button.waitFor();
});
