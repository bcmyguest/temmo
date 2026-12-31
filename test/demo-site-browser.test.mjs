// The static demo at /temmo/demo/: every thread, the four harness logos, decisions, tasks, PRs, a send that goes nowhere, and no request off the demo.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { productionDistDir } from "../lib/ui-build-output.ts";
import { CONVERSATIONS } from "../scripts/demo-site/conversations.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WEB = join(ROOT, "web");
const PREFIX = "/temmo/demo/";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png" };
// The build needs a production build of web/ (npm run build) and a browser; neither is in the default test run.
const built = existsSync(join(WEB, productionDistDir(WEB), "BUILD_ID"));
const skip = process.env.TEMMO_BROWSER_TEST !== "1" ? "set TEMMO_BROWSER_TEST=1" : !built && "no production build of web/: run npm run build first";
// Serves an existing build instead of building again; used to show the tests fail on an older build.
const EXISTING = process.env.TEMMO_DEMO_DIR;
const HARNESSES = ["claude", "codex", "cursor", "opencode"];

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

describe("the built demo", { skip, timeout: 900_000 }, () => {
  let base;
  let server;
  let browser;
  before(async () => {
    let out = EXISTING;
    if (!out) {
      out = join(mkdtempSync(join(os.tmpdir(), "temmo-demo-site-")), "demo");
      fileEnd.after(() => rmSync(join(out, ".."), { recursive: true, force: true, maxRetries: 3 }));
      await run(process.execPath, [join(ROOT, "scripts/demo-site/build.mjs"), out], { cwd: ROOT, timeout: 800_000, env: process.env });
    }
    server = await serve(out);
    base = `http://127.0.0.1:${server.address().port}${PREFIX}`;
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  });
  after(async () => {
    await browser?.close();
    server?.close();
  });

  /** A phone-sized page that records every error, failed status and off-demo request. */
  async function openPage(size = { width: 390, height: 844 }) {
    const page = await browser.newPage({ viewport: size, isMobile: size.width < 800, hasTouch: size.width < 800 });
    const problems = [];
    page.on("pageerror", error => problems.push("page error: " + error.message));
    page.on("console", message => { if (message.type() === "error") problems.push("console: " + message.text()); });
    page.on("response", response => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.protocol === "data:" || url.protocol === "blob:") return;
      if (url.origin !== new URL(base).origin || !url.pathname.startsWith(PREFIX)) problems.push("request outside the demo: " + request.url());
    });
    page.problems = problems;
    return page;
  }
  /** Fails when the page still shows a loading line or the demo's no-recording message. */
  async function assertSettled(page, label) {
    const text = await page.locator("body").innerText();
    assert.doesNotMatch(text, /Loading (conversation|project chat)/, `${label} still shows a loading line`);
    assert.doesNotMatch(text, /Not recorded in this demo/, `${label} has no recording`);
  }
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  test("the demo shows the home screen, the banner and the layout at three sizes", { timeout: 300_000 }, async () => {
    const page = await openPage({ width: 360, height: 800 });
    await page.goto(base + "#home", { waitUntil: "load" });
    assert.equal(await page.locator('meta[name="robots"]').getAttribute("content"), "noindex");
    await page.getByText("Settings page polish").first().waitFor({ timeout: 60_000 });
    assert.equal(await page.locator("#demo-banner").innerText(), "Demo with sample data");
    // The banner reserves its own strip: the topmost app control starts below it.
    const bannerBox = await page.locator("#demo-banner").boundingBox();
    assert.ok(bannerBox && bannerBox.width >= 359, "the banner spans the 360 px screen");
    assert.equal(await page.evaluate(() => document.elementFromPoint(180, 14)?.id), "demo-banner");
    assert.equal(await overflow(page), 0, "the home screen does not overflow at 360 px");
    for (const size of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      const sized = await openPage(size);
      await sized.goto(base + "#home", { waitUntil: "load" });
      await sized.getByText("Settings page polish").first().waitFor({ timeout: 60_000 });
      const label = `${size.width}x${size.height}`;
      const banner = await sized.locator("#demo-banner").boundingBox();
      const title = await sized.getByText("Home", { exact: true }).first().boundingBox();
      const menu = await sized.getByText("Menu", { exact: true }).first().boundingBox();
      assert.ok(title && banner && title.y >= banner.y + banner.height, `the header title sits below the banner at ${label}`);
      assert.ok(menu && menu.y + menu.height <= size.height, `the tab bar or menu stays on screen at ${label}`);
      assert.deepEqual(sized.problems, [], `no errors at ${label}`);
      await sized.close();
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("every thread and its session chats show their messages, and the four harness logos show", { timeout: 600_000 }, async () => {
    const page = await openPage();
    for (const { project, id, first, sessions } of CONVERSATIONS) {
      await page.goto(`${base}#project=${project}&level=thread&thread=${id}`, { waitUntil: "load" });
      await page.getByText(first).first().waitFor({ timeout: 60_000 });
      await assertSettled(page, id);
      assert.equal(await overflow(page), 0, `${id} does not overflow at 390 px`);
      for (const [name, text] of sessions) {
        await page.keyboard.press("Escape");
        await page.locator("button:not([data-tool-row]):visible", { hasText: name }).first().click();
        await page.getByText(text).first().waitFor({ timeout: 60_000 });
        await assertSettled(page, `${id} ${name}`);
        assert.equal(await overflow(page), 0, `${id} ${name} does not overflow at 390 px`);
        await page.goto(`${base}#project=${project}&level=thread&thread=${id}`, { waitUntil: "load" });
        await page.getByText(first).first().waitFor({ timeout: 60_000 });
      }
    }
    await page.goto(base + "#home", { waitUntil: "load" });
    await page.getByText("All threads").first().click();
    for (const peer of HARNESSES) {
      assert.ok(await page.locator(`svg[role="img"][aria-label="${peer}"]`).count() > 0, `the ${peer} logo shows`);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("the thread chat sends nothing and the send shows the demo notice", { timeout: 300_000 }, async () => {
    const page = await openPage({ width: 360, height: 800 });
    await page.goto(base + "#home", { waitUntil: "load" });
    await page.getByText("Settings page polish").first().waitFor({ timeout: 60_000 });
    await page.getByText("All threads").first().click();
    await page.getByText("Checkout retry backoff").first().click();
    await page.getByText("Checkout lead").first().click();
    await page.getByText("Retries back off and stop after").first().waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: /^close/i }).first().click();
    assert.equal(await overflow(page), 0, "the chat does not overflow at 360 px");
    const composer = page.locator("#composer");
    await composer.fill("Thanks, that looks right.");
    await composer.press("Enter");
    await page.getByText("This is a demo. Nothing is sent.").first().waitFor({ timeout: 10_000 });
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("Decisions, every project's tasks and PRs, and the menu load without an error", { timeout: 600_000 }, async () => {
    const page = await openPage();
    await page.goto(base + "#home", { waitUntil: "load" });
    await page.getByText("Open Decisions").first().click();
    await page.getByText("git push -u origin checkout-retry").first().waitFor({ timeout: 60_000 });
    await page.getByText("Should the sign-up button say Start free").first().waitFor({ timeout: 60_000 });
    await assertSettled(page, "Decisions");
    for (const project of ["harbor-web", "harbor-api"]) {
      await page.goto(`${base}#project=${project}`, { waitUntil: "load" });
      await page.locator("button, a, [role=tab]").filter({ hasText: /^Tasks/ }).first().click();
      await page.getByText("Backlog").first().waitFor({ timeout: 60_000 });
      await assertSettled(page, `${project} tasks`);
      assert.equal(await overflow(page), 0, `${project} tasks do not overflow at 390 px`);
      await page.locator("button, a, [role=tab]").filter({ hasText: /^PRs/ }).first().click();
      await page.waitForTimeout(1000);
      await assertSettled(page, `${project} PRs`);
      assert.equal(await overflow(page), 0, `${project} PRs do not overflow at 390 px`);
    }
    await page.goto(base + "#home", { waitUntil: "load" });
    await page.locator('[aria-label="Menu"]').first().click();
    await page.waitForTimeout(1000);
    await assertSettled(page, "Menu");
    assert.deepEqual(page.problems, []);
    await page.close();
  });
});
