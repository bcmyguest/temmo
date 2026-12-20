// Screenshots every screen of the UI at phone and desktop width, for comparing the design against other agent
// consoles. Reuses the smoke fixture so the data is deterministic and no live session is touched.
//   node tools/shots.mjs [--out <dir>]
import { existsSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { phoneFixture } from "./smoke-ui.mjs";

const CHROME = "/home/b/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "/tmp/dbg/shots";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || (existsSync(CHROME) ? CHROME : undefined) });
const fixture = await phoneFixture({ homeSessions: true, threads: true, automation: true, factory: true });

const screens = [
  ["home", "level=home"],
  ["progress", "level=progress"],
  ["pull-requests", "level=pull-requests"],
  ["inbox", "level=inbox"],
  ["project", `project=${fixture.project}`],
  ["tasks", `project=${fixture.project}&level=tasks`],
  ["new-session", `project=${fixture.project}&compose=1`],
  ["patterns", "level=patterns"],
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
await browser.close();
if (fixture.stop) await fixture.stop();
console.log(`wrote ${screens.length * 2} screenshots to ${out}`);
if (errors.length) console.log("errors:\n" + errors.join("\n"));
