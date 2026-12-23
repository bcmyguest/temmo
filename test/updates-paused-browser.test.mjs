// The "Updates paused" banner shows on every screen, the phone's list screen included, and gives the command that returns to main.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

// Set TEMMO_SCREENSHOTS to a directory to keep the banner at both widths, light and dark.
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const SUBJECT = "feat(chat): keep the draft when the phone locks";
const REF = "feat/a-long-branch-name-that-wraps-on-a-phone";
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

// The fixture's home gets a host checkout whose origin/main is two commits past the deployed tree.
function hold(stateDir) {
  const home = dirname(stateDir), host = join(home, "ai-collab"), tree = join(home, "deployed");
  for (const dir of [host, tree]) mkdirSync(dir);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: host, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } }).trim();
  git("init", "--quiet", "-b", "main");
  git("commit", "--quiet", "--allow-empty", "-m", SUBJECT);
  const sha = git("rev-parse", "HEAD");
  for (const name of ["one", "two"]) git("commit", "--quiet", "--allow-empty", "-m", name);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(stateDir, "deploy-last.json"), JSON.stringify({ status: "deployed", ref: REF, tree, sha, subject: SUBJECT }));
  symlinkSync(tree, join(stateDir, "current"));
}

for (const [name, options, hashes] of [
  ["phone", { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }, ["home", "project"]],
  ["desktop", { viewport: { width: 1024, height: 768 } }, ["home", "project"]],
]) {
  test(`${name}: the banner counts what is behind and gives the return command on Home and in a project`, browserTest, async (t) => {
    const fixture = await phoneFixture();
    t.after(() => fixture.close());
    hold(fixture.stateDir);
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const context = await browser.newContext(options);
    const page = await context.newPage();
    for (const screen of hashes) {
      await page.goto("about:blank");
      await page.goto(fixture.url + "/#" + (screen === "home" ? "home" : new URLSearchParams({ project: fixture.project, level: "project" })));
      const banner = page.getByRole("region", { name: "Updates paused" });
      await banner.getByText("Updates paused, 2 behind").waitFor({ timeout: scaled(15_000) });
      const text = await banner.innerText();
      assert.ok(text.includes(SUBJECT) && text.includes(REF) && text.includes("temmo deploy --main"), text);
      assert.equal(await page.getByText("deployed: " + REF).count(), 0, "one banner, not two");
      const box = await banner.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= options.viewport.width, JSON.stringify(box));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
      const copy = banner.getByRole("button", { name: "Copy code" });
      if (options.hasTouch) {
        const size = await copy.boundingBox();
        assert.ok(size.width >= 44 && size.height >= 44, JSON.stringify(size));
      }
      for (const colorScheme of SHOTS ? ["light", "dark"] : []) {
        await page.evaluate(theme => localStorage.setItem("theme", theme), colorScheme);
        await page.reload();
        await banner.getByText("Updates paused, 2 behind").waitFor();
        await page.screenshot({ path: join(SHOTS, `${name}-${screen}-${colorScheme}.png`) });
      }
    }
    if (!options.hasTouch) return;
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Threads" }).click();
    await page.getByRole("complementary", { name: "Projects and threads" }).waitFor();
    assert.ok(await page.getByRole("region", { name: "Updates paused" }).isVisible(), "the list screen keeps the banner");
  });
}
