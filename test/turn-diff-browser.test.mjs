// The Diff tab's turn picker (web/app/session-diff.tsx): one turn beside the whole branch, and what it says when a turn
// has no recorded boundary. TEMMO_SHOT_DIR=<dir> also writes each state at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { beginTurn, endTurn } from "../lib/turn-snapshots.ts";
import { diffWorktree } from "../tools/diff-fixture.mjs";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;

test("the Diff tab shows one turn's changes, and says so when a turn was not recorded", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true });
  t.after(() => fixture.close());
  const thread = fixture.threads.find(item => item.id === "th_00000000000000a1");
  const write = diffWorktree(thread);
  const [lead] = thread.sessions;
  const scope = { stateDir: fixture.stateDir, project: fixture.project };
  const begin = (prompt, extra) => beginTurn(scope, lead, { cwd: thread.worktree, prompt, env: process.env, ...extra });
  await begin("Try it in the sandbox", { unreadable: "the agent works in a sandbox" });
  await begin("Give the rail a gap between its rows");
  write("rail.css", ".rail {\n  display: grid;\n  gap: 0.5rem;\n}\n");
  await endTurn(scope, lead, process.env);

  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const url = `${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(lead)}&tab=diff`;
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const phone = width === 360;
    const page = await browser.newPage({ viewport: { width, height: phone ? 800 : 768 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(url);
    const picker = page.getByLabel("Changes from");
    const review = page.locator("[data-diff-review]");
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    await review.getByText("2 files changed").waitFor();
    await picker.locator("option").nth(2).waitFor({ state: "attached" });
    if (phone) assert.ok((await picker.boundingBox()).height >= 44, "the picker is a 44 px target");
    await shot("turn-branch");

    await picker.selectOption({ index: 1 });
    await review.getByText(/1 file changed in the turn from/).waitFor();
    await review.getByText("gap: 0.5rem;").first().waitFor();
    assert.equal(await page.locator('[data-diff-file="sidebar.css"]').count(), 0, "an earlier commit is no part of this turn");
    await page.getByText("Everything that changed in this folder during the turn, whoever changed it.").waitFor();
    await shot("turn-one");

    await picker.selectOption({ index: 2 });
    await page.getByText("There is no diff for this turn: the agent works in a sandbox.").waitFor();
    assert.equal(await review.count(), 0);
    await shot("turn-unrecorded");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll");
    await page.getByRole("button", { name: "Show the whole branch" }).click();
    await review.getByText("2 files changed").waitFor();
    await page.close();
  }
});
