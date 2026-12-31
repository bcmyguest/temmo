// The static demo at /temmo/demo/: its threads, a chat, the waiting approval, a send that goes nowhere, and no request off the demo.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { productionDistDir } from "../lib/ui-build-output.ts";
import { tempDir } from "./helpers/tmp.mjs";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WEB = join(ROOT, "web");
const PREFIX = "/temmo/demo/";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png" };
// The build needs a production build of web/ (npm run build) and a browser; neither is in the default test run.
const built = existsSync(join(WEB, productionDistDir(WEB), "BUILD_ID"));
const skip = process.env.TEMMO_BROWSER_TEST !== "1" ? "set TEMMO_BROWSER_TEST=1" : !built && "no production build of web/: run npm run build first";

/** Serves dir under /temmo/demo/ and nothing else, as GitHub Pages does for the built site. */
function serve(dir) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (!path.startsWith(PREFIX)) { res.writeHead(404).end(); return; }
    let file = join(dir, normalize(path.slice(PREFIX.length)));
    if (file.endsWith("/") || (existsSync(file) && statSync(file).isDirectory())) file = join(file, "index.html");
    if (!file.startsWith(dir) || !existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("a browser that cannot launch fails the build and exits", { skip, timeout: 180_000 }, async (t) => {
  const out = join(tempDir(t, "temmo-demo-launch-"), "demo");
  const started = Date.now();
  await assert.rejects(run(process.execPath, [join(ROOT, "scripts/demo-site/build.mjs"), out], { cwd: ROOT, timeout: 150_000, env: { ...process.env, CHROME_PATH: "/bin/false" } }), error => {
    assert.notEqual(error.code, 0);
    assert.notEqual(error.killed, true, "the build hung until the test killed it");
    return true;
  });
  assert.ok(Date.now() - started < 120_000, "the failure exits within two minutes");
});

test("the demo shows threads, a chat and the waiting approval, and sends nothing", { skip, timeout: 900_000 }, async (t) => {
  const out = join(tempDir(t, "temmo-demo-site-"), "demo");
  await run(process.execPath, [join(ROOT, "scripts/demo-site/build.mjs"), out], { cwd: ROOT, timeout: 800_000, env: process.env });
  const server = await serve(out);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
  const problems = [];
  page.on("pageerror", error => problems.push("page error: " + error.message));
  page.on("console", message => { if (message.type() === "error") problems.push("console: " + message.text()); });
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return;
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith(PREFIX)) problems.push("request outside the demo: " + request.url());
  });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  await page.goto(base + "#home", { waitUntil: "load" });
  assert.equal(await page.locator('meta[name="robots"]').getAttribute("content"), "noindex");
  await page.getByText("Settings page polish").first().waitFor({ timeout: 60_000 });
  assert.equal(await page.locator("#demo-banner").innerText(), "Demo with sample data");
  // The banner reserves its own strip: the topmost app control starts below it.
  const bannerBox = await page.locator("#demo-banner").boundingBox();
  assert.ok(bannerBox && bannerBox.width >= 359, "the banner spans the 360 px screen");
  assert.equal(await page.evaluate(() => document.elementFromPoint(180, 14)?.id), "demo-banner");
  assert.equal(await overflow(), 0, "the home screen does not overflow at 360 px");

  for (const size of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const sized = await browser.newPage({ viewport: size, isMobile: size.width < 800, hasTouch: size.width < 800 });
    await sized.goto(base + "#home", { waitUntil: "load" });
    await sized.getByText("Settings page polish").first().waitFor({ timeout: 60_000 });
    const label = `${size.width}x${size.height}`;
    const banner = await sized.locator("#demo-banner").boundingBox();
    const title = await sized.getByText("Home", { exact: true }).first().boundingBox();
    const menu = await sized.getByText("Menu", { exact: true }).first().boundingBox();
    assert.ok(title && banner && title.y >= banner.y + banner.height, `the header title sits below the banner at ${label}`);
    assert.ok(menu && menu.y + menu.height <= size.height, `the tab bar or menu stays on screen at ${label}`);
    await sized.close();
  }

  await page.getByText("All threads").first().click();
  await page.getByText("Checkout retry backoff").first().click();
  await page.getByText("Checkout lead").first().click();
  await page.getByText("Retries now back off").first().waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: /^close/i }).first().click();
  assert.equal(await overflow(), 0, "the chat does not overflow at 360 px");

  const composer = page.locator("#composer");
  await composer.fill("Thanks, that looks right.");
  await composer.press("Enter");
  await page.getByText("This is a demo. Nothing is sent.").first().waitFor({ timeout: 10_000 });

  await page.goto(base + "#home", { waitUntil: "load" });
  await page.getByText("Open Decisions").first().click();
  await page.getByText("git push -u origin checkout-retry").first().waitFor({ timeout: 60_000 });
  assert.equal(await overflow(), 0, "the approval does not overflow at 360 px");

  await page.goto(base + "#project=harbor-web", { waitUntil: "load" });
  await page.locator("button, a, [role=tab]").filter({ hasText: /^Tasks/ }).first().click();
  await page.getByText("Backlog").first().waitFor({ timeout: 60_000 });
  assert.equal(await overflow(), 0, "the project tasks do not overflow at 360 px");

  assert.deepEqual(problems, []);
});
