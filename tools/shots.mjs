// Screenshots every screen of the UI at phone and desktop width, for comparing the design against other agent
// consoles. Reuses the smoke fixture so the data is deterministic and no live session is touched.
//   node tools/shots.mjs [--out <dir>]
import { existsSync, mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { SIDEBAR_CSS, diffWorktree } from "./diff-fixture.mjs";
import { phoneFixture } from "./smoke-ui.mjs";

const CHROME = "/home/b/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "/tmp/dbg/shots";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || (existsSync(CHROME) ? CHROME : undefined) });
const fixture = await phoneFixture({ homeSessions: true, threads: true, automation: true, factory: true, checkouts: true });

// The "UI redesign" thread's session gets a real worktree, so its Diff tab has something to show.
const redesign = fixture.threads.find(thread => thread.id === "th_00000000000000a1");
const writeTree = diffWorktree(redesign, { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
const lead = redesign.sessions[0];
const sessionHash = `project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(lead)}&tab=diff`;

const screens = [
  ["home", "level=home"],
  ["progress", "level=progress"],
  ["pull-requests", "level=pull-requests"],
  ["inbox", "level=inbox"],
  ["project", `project=${fixture.project}`],
  ["tasks", `project=${fixture.project}&level=tasks`],
  ["new-session", `project=${fixture.project}&compose=1`],
  ["patterns", "level=patterns"],
  ["session-diff", sessionHash],
];

const errors = [];
for (const [name, hash] of screens) {
  for (const [width, height, tag] of [[390, 844, "phone"], [1280, 900, "desktop"]]) {
    const page = await browser.newPage({ viewport: { width, height }, ...(width < 768 ? { isMobile: true, hasTouch: true } : {}) });
    page.on("pageerror", (error) => errors.push(`${name}/${tag}: ${error.message}`));
    try {
      await page.goto(`${fixture.url}/#${hash}`, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${out}/${name}-${tag}.png` });
    } catch (error) {
      errors.push(`${name}/${tag}: ${error.message}`);
    }
    await page.close();
  }
}
// The session edits a file while its Diff tab is open: the tab should follow it.
const { activityTopic } = await import("../lib/config.ts");
const { buildActivity } = await import("../lib/activity.ts");
for (const [width, height, tag] of [[390, 844, "phone"], [1280, 900, "desktop"]]) {
  const page = await browser.newPage({ viewport: { width, height }, ...(width < 768 ? { isMobile: true, hasTouch: true } : {}) });
  page.on("pageerror", (error) => errors.push(`session-diff-edited/${tag}: ${error.message}`));
  await page.goto(`${fixture.url}/#${sessionHash}`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForTimeout(2500);
  writeTree("sidebar.css", SIDEBAR_CSS.replace("}", `  gap: ${tag === "phone" ? "0.5rem" : "0.75rem"};\n}`));
  const cfg = { project: fixture.project, peer: "claude", session: lead.split("#")[1] };
  const edit = { type: "tool_result", tool: "Edit", callId: "edit-" + tag, input: { file_path: "sidebar.css" }, output: "The file sidebar.css has been updated." };
  fixture.inject(activityTopic(fixture.project), buildActivity(cfg, "claude", edit, new Date().toISOString()).message);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/session-diff-stale-${tag}.png` });
  await page.waitForTimeout(5000);
  await page.screenshot({ path: `${out}/session-diff-edited-${tag}.png` });
  await page.close();
}
await browser.close();
await fixture.close();
console.log(`wrote ${screens.length * 2 + 4} screenshots to ${out}`);
if (errors.length) console.log("errors:\n" + errors.join("\n"));
