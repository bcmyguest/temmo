// The shared diff view (web/app/diff-review.tsx) on a build review and on a PR: header, jump list, large and binary files.
// TEMMO_SHOT_DIR=<dir> also writes each surface at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { diffFiles } from "../lib/pr-flow.ts";
import { addTask, reviewPacket, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const source = (from, to, value) => Array.from({ length: to - from }, (_, i) => `export const value${from + i} = ${value};\n`).join("");

/** A project whose task "decision-first" waits on a review of a four-file build. */
async function reviewFixture(t) {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const home = dirname(fixture.stateDir), root = join(home, fixture.project);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  const write = (name, body) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), body); };
  git("init", "-q", "-b", "main");
  write("web/app/components/navigation/sidebar-section.tsx", source(0, 40, 1));
  write("public/logo.png", Buffer.from([0, 1, 2]));
  git("add", "-A");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "-b", "builder/sidebar");
  write("web/app/components/navigation/sidebar-section.tsx", source(0, 20, 1) + source(20, 40, 2));
  write("public/logo.png", Buffer.from([0, 3]));
  write("data/rows.ts", source(0, 450, 3));
  write("notes.md", "# Notes\nThe sidebar remembers its width.\n");
  git("add", "-A");
  git("commit", "-qm", "Keep the sidebar width");
  const commit = git("rev-parse", "HEAD").trim();
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "sidebar-width", title: "Keep the sidebar width across reloads", priority: "P1" });
  Object.assign(doc.tasks[0], { status: "review", review: reviewPacket({ submission: "sub-1", commit, base, branch: "builder/sidebar",
    criteria: "The sidebar opens at the width it had.", check: { code: 0, text: "" }, numstat: git("diff", "--numstat", base, commit) }) });
  writeStore(taskStoreFile(fixture.project, { HOME: home, XDG_DATA_HOME: join(home, "data") }), doc);
  const { files } = diffFiles(git("diff", base, commit));
  const pr = { project: fixture.project, repo: "o/one", number: 7, title: "Keep the sidebar width across reloads", url: "https://example.invalid/o/one/pull/7",
    branch: "builder/sidebar", headSha: commit, additions: 474, deletions: 20, task: "sidebar-width", approved: false, checks: "success", gate: { merge: false, reason: "not approved" } };
  return { fixture, files, pr };
}

async function openReview(page, fixture) {
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=tasks&task=sidebar-width`);
  await page.getByText("View the diff").click({ timeout: scaled(15_000) });
  const view = page.locator("[data-diff-review]");
  await view.getByText("4 files changed").waitFor({ timeout: scaled(15_000) });
  return view;
}

async function openPr(page, fixture, pr, files) {
  await page.route("**/api/pr-flow?**", route => route.fulfill({ json: { enabled: true, repos: [{ project: fixture.project, repo: "o/one", base: "main" }], prs: [pr] } }));
  await page.route("**/api/pr-flow/diff?**", route => route.fulfill({ json: { files } }));
  await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
  await page.getByText("Diff", { exact: true }).click({ timeout: scaled(15_000) });
  const view = page.locator("[data-diff-review]");
  await view.getByText("4 files changed").waitFor({ timeout: scaled(15_000) });
  return view;
}

const card = (view, path) => view.locator(`[data-diff-file="${path}"]`);
// The plain-text fallback holds the same code, so wait for a label only the renderer draws and for raw headers to go.
async function highlighted(view) {
  await card(view, LONG).getByText("17 unmodified lines").first().waitFor({ timeout: scaled(15_000) });
  await view.getByText(/^diff --git/).waitFor({ state: "detached", timeout: scaled(15_000) });
}
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const LONG = "web/app/components/navigation/sidebar-section.tsx";

test("a build review and a PR read their diff in the app, with a jump list and honest large and binary files", browserTest, async (t) => {
  const { fixture, files, pr } = await reviewFixture(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  const phone = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
  let view = await openReview(phone, fixture);
  await view.getByText("+472", { exact: true }).waitFor();
  assert.equal(await card(view, "public/logo.png").getByText("Binary file changed.").isVisible(), true);
  await highlighted(view);
  const rows = card(view, "data/rows.ts");
  await rows.getByText("Large file: 450 changed lines").waitFor();
  await rows.getByRole("button", { name: "Show anyway" }).click();
  await rows.getByText("value449").first().waitFor({ timeout: scaled(15_000) });
  // The closed list opens, jumps to a card collapsed by hand, reopens it, and closes itself.
  await card(view, LONG).locator("summary").click();
  await view.getByText("Jump to file").click();
  await view.getByRole("navigation", { name: "Changed files" }).getByRole("button", { name: /sidebar-section/ }).click();
  await phone.waitForFunction(path => {
    const node = document.querySelector(`[data-diff-file="${path}"]`);
    return node.open && node.querySelector("summary") === document.activeElement && node.getBoundingClientRect().top < window.innerHeight / 2;
  }, LONG);
  assert.equal(await view.getByRole("navigation", { name: "Changed files" }).isVisible(), false);
  assert.equal(await phone.getByRole("button", { name: "Accept build" }).count(), 1);
  assert.ok(await noSideScroll(phone), "the phone page does not scroll sideways");

  const desktop = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  view = await openPr(desktop, fixture, pr, files);
  const rail = view.getByRole("navigation", { name: "Changed files" });
  assert.equal(await rail.getByRole("button").count(), 4);
  await card(view, "data/rows.ts").getByText(/over the 400 this page loads/).waitFor();
  assert.equal(await card(view, "data/rows.ts").getByRole("link", { name: "Read it on the pull request" }).getAttribute("href"), pr.url + "/files");
  assert.equal(await card(view, "data/rows.ts").getByRole("button").count(), 0);
  await highlighted(view);
  await rail.getByRole("button", { name: /sidebar-section/ }).click();
  await desktop.waitForFunction(path => document.querySelector(`[data-diff-file="${path}"]`).getBoundingClientRect().top < 150, LONG);
  assert.ok(Math.abs((await rail.boundingBox()).y - (await card(view, LONG).boundingBox()).y) < 40, "the rail stays beside the file after a jump");
  assert.ok(await noSideScroll(desktop), "the desktop page does not scroll sideways");

  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 768 }, colorScheme, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    for (const [name, open] of [["review", () => openReview(page, fixture)], ["pr", () => openPr(page, fixture, pr, files)]]) {
      const shown = await open();
      await highlighted(shown);
      const shot = part => page.screenshot({ path: join(shots, `${name}${part}-${width}-${colorScheme}.png`), animations: "disabled" });
      await shot("");
      if (width === 360) { await shown.getByText("Jump to file").click(); await shot("-jump"); }
      await shown.getByRole("navigation", { name: "Changed files" }).getByRole("button", { name: /sidebar-section/ }).click();
      await page.waitForFunction(path => document.querySelector(`[data-diff-file="${path}"]`).getBoundingClientRect().top < 150, LONG);
      await shot("-file");
    }
    await page.close();
  }
});
