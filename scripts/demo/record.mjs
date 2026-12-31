#!/usr/bin/env node
/**
 * Records the README demo: scripts/demo/world.mjs supplies an invented project and the real, built Next.js UI, and
 * scenario.mjs taps through it in a 390×844 dark phone viewport. CDP Page.startScreencast captures a frame per paint and
 * encode.mjs resamples them to 30 fps for the MP4, WebM and README GIF. Touches no real bus topic, config or session.
 * Usage: npm run demo [-- --out docs/demo.gif --keep] (also writes demo.mp4, demo.webm and demo-poster.png beside --out)
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { site } from "../../site/src/site.config.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const { values: args } = parseArgs({ options: { out: { type: "string", default: join(ROOT, "docs/demo.gif") }, keep: { type: "boolean", default: false } } });

const PLAYWRIGHT_CACHE = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), ".cache/ms-playwright");
// Isolate this process before any temmo module reads the environment: a throwaway HOME, the in-process bus, no real project.
// Keep the build directory choice before the TEMMO_* scrub below; next() reads it when the UI starts.
const NEXT_DIST = process.env.TEMMO_NEXT_DIST || ".next";
const work = mkdtempSync(join(tmpdir(), "temmo-demo-"));
const home = join(work, "home");
mkdirSync(join(home, ".codex"), { recursive: true });
for (const key of Object.keys(process.env)) if (key.startsWith("TEMMO_") || key.startsWith("AI_COLLAB_") || key.startsWith("CODEX_") || key.startsWith("CLAUDE")) delete process.env[key];
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
for (const [key, dir] of [["XDG_DATA_HOME", ".local/share"], ["XDG_CONFIG_HOME", ".config"], ["XDG_STATE_HOME", ".local/state"], ["XDG_CACHE_HOME", ".cache"]]) process.env[key] = join(home, dir);
process.env.TEMMO_NEXT_DIST = NEXT_DIST;

const { chromium } = await import("playwright-core");
const { installUi } = await import(join(ROOT, "web/server/ui.ts"));
const { demoWorld } = await import("./world.mjs");
const { compose, scenario } = await import("./scenario.mjs");
const { installClock, skip, step } = await import("./stepped.mjs");
const { encode, summary, LAYOUT, TAP_PRESS_S, VIEWPORT } = await import("./encode.mjs");

// The app's own typeface, inlined because the cards render from a string.
const FONT = readFileSync(join(ROOT, "web/app/fonts/hanken-grotesk-latin-wght-normal.woff2")).toString("base64");
// The app's dark palette (web/app/globals.css): navy ink, periwinkle and the amber accent.
const STAGE_CSS = `@font-face{font-family:Grotesk;font-weight:100 900;src:url(data:font/woff2;base64,${FONT})}
*{box-sizing:border-box;margin:0}body{width:${LAYOUT.width}px;height:${LAYOUT.height}px;overflow:hidden;font-family:Grotesk,sans-serif;color:#eef0ff;background:#1d2254}`;

function chromePath() {
  if (process.env.DEMO_CHROME) return process.env.DEMO_CHROME;
  try { const bundled = chromium.executablePath(); if (existsSync(bundled)) return bundled; } catch {}
  const cache = PLAYWRIGHT_CACHE;
  const found = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split("-")[1] - a.split("-")[1]) : [];
  for (const dir of found) for (const exe of ["chrome-linux64/chrome", "chrome-linux/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"]) if (existsSync(join(cache, dir, exe))) return join(cache, dir, exe);
  throw new Error("No Chromium found: set DEMO_CHROME or run `npx playwright-core install chromium`");
}

async function startNext(instance) {
  installUi(instance);
  const next = createRequire(join(ROOT, "package.json"))("next");
  const app = next({ dir: join(ROOT, "web"), dev: false, hostname: "127.0.0.1", port: 0 });
  await app.prepare();
  const handle = app.getRequestHandler();
  const server = http.createServer((req, res) => handle(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: "http://127.0.0.1:" + server.address().port, close: () => { server.closeAllConnections(); server.close(); } };
}

// Camera, caption, tap and speed marks against wall-clock time, plus CDP screencast frames (device pixels, one per paint) to files.
// Each frame keeps the compositor's timestamp, so encode.mjs can resample to a steady rate however unevenly paints arrive.
async function recorder(page, dir) {
  const frames = [], cameras = [], captions = [], speeds = [], taps = [];
  const writes = [];
  let count = 0, cdp, late = 0, held = null;
  // Recording time. It is held while a page is filmed or work goes unseen, and runs on with the next live picture, so nothing in between adds time.
  const now = () => held ?? Date.now() - late;
  const save = (picture, t, filmed) => {
    const file = `f${String(count++).padStart(5, "0")}.png`;
    writes.push(writeFile(join(dir, file), picture));
    frames.push({ t, file, ...(filmed && { filmed }) });
  };
  const stopCast = () => cdp?.send("Page.stopScreencast").catch(() => {});
  // Records this browser tab from now on; the phone shows one tab at a time.
  const show = async (tab) => {
    await stopCast();
    const from = held ?? -Infinity;
    let first;
    const painted = new Promise((ok) => { first = ok; });
    const own = cdp = await tab.context().newCDPSession(tab);
    own.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      own.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      if (own !== cdp) return;
      save(Buffer.from(data, "base64"), held ?? (metadata.timestamp ? Math.max(from, Math.round(metadata.timestamp * 1000) - late) : now()));
      first();
    });
    await tab.bringToFront();
    await own.send("Page.startScreencast", { format: "png", maxWidth: VIEWPORT.width * 2, maxHeight: VIEWPORT.height * 2, everyNthFrame: 1 });
    // A paint at the start, so the tab has a frame even if it stays still.
    await tab.evaluate(() => { document.body.style.outline = "0 solid transparent"; requestAnimationFrame(() => { document.body.style.outline = ""; }); });
    await painted;
    if (held !== null) late = Date.now() - held;
    held = null;
  };
  await show(page);
  const wait = (ms) => page.waitForTimeout(ms);
  return {
    frames, cameras, captions, speeds, taps, show, now, t0: now(),
    caption(title, sub) { captions.push({ t: now(), title, sub, step: captions.length + 1 }); },
    // Taps an element; the ring drawn at that point is the one thing the encoder adds to the screen.
    async tap(target) {
      await target.scrollIntoViewIfNeeded();
      const { x, y, width, height } = await target.boundingBox();
      taps.push({ t: now(), points: [{ x: x + width / 2, y: y + height / 2 }] });
      await wait(TAP_PRESS_S * 1000);
      await target.click();
    },
    wait,
    // Runs fn off the recording: no pictures, and its time does not count.
    async unseen(fn) { held = now(); await stopCast(); cdp = null; await fn(); },
    // Leaves out a wait or a repeated step on the phone: fn runs unseen, and the film goes on from the screen it ends on.
    async cut(fn) { await this.unseen(fn); await show(page); },
    skip,
    // Films ms of a page's own time picture by picture. touch.tap {x, y} is shown, then tapped first; touch.drag [[fromX, fromY, toX, toY], ...] moves one finger per item meanwhile.
    async step(tab, ms, touch = {}) {
      await stopCast();
      cdp = null;
      const film = async (length, act) => {
        const from = now();
        await step(tab, length, (picture, at) => save(picture, from + at, true), act);
        held = from + length;
      };
      if (touch.tap) {
        taps.push({ t: now(), points: [touch.tap] });
        await film(TAP_PRESS_S * 1000);
        await tab.touchscreen.tap(touch.tap.x, touch.tap.y);
      }
      if (!touch.drag) return film(ms);
      const fingers = await tab.context().newCDPSession(tab);
      const send = (type, touchPoints) => fingers.send("Input.dispatchTouchEvent", { type, touchPoints });
      const at = (k) => touch.drag.map(([x, y, toX, toY], id) => ({ x: x + (toX - x) * k, y: y + (toY - y) * k, id }));
      const from = now();
      await send("touchStart", at(0));
      await film(ms, async (k) => { taps.push({ t: from + k * ms, held: true, points: at(k) }); await send("touchMove", at(k)); });
      await send("touchEnd", []);
      await fingers.detach();
    },
    async stop() { await wait(200); await stopCast(); await Promise.all(writes); },
  };
}

// The dark wordmark (docs/logo-dark.svg) heads the title and end cards.
const LOGO = readFileSync(join(ROOT, "docs/logo-dark.svg"), "utf8").replace(/ width="\d+" height="\d+"/, ' width="100%"');

// Caption stages, title and end cards rendered as PNGs at the output size.
async function renderCards(browser, dir, captions) {
  const page = await browser.newPage({ viewport: { width: LAYOUT.width, height: LAYOUT.height }, deviceScaleFactor: 1 });
  const s = LAYOUT.screen, b = LAYOUT.bezel;
  const phone = `<div style="position:absolute;left:${s.left - b}px;top:${s.top - b}px;width:${s.width + 2 * b}px;height:${s.height + 2 * b}px;border-radius:${s.radius + b}px;background:#0b0d26;border:1px solid #5661ad"></div>`;
  const shot = async (html, name) => { await page.setContent(`<style>${STAGE_CSS}</style>${html}`); await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: join(dir, name) }); return name; };
  for (const c of captions) {
    c.stage = await shot(`<div style="position:absolute;left:0;right:0;top:26px;text-align:center">
      <div style="font-weight:700;font-size:32px;line-height:38px;letter-spacing:-.015em">${c.title}</div>
      <div style="margin-top:6px;font-size:20px;line-height:26px;color:#ffcf85">${c.sub}</div></div>${phone}`, `stage-${c.step}.png`);
  }
  const card = (head, line) => `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:32px;padding:32px">
    <div role="img" aria-label="Temmo" style="width:300px">${LOGO}</div>
    <div style="font-size:38px;font-weight:700;line-height:1.15;letter-spacing:-.02em;text-wrap:balance">${head}</div>
    ${line}</div>`;
  const title = await shot(card(site.tagline, `<div style="font-size:23px;line-height:1.4;color:#c9cef0;text-wrap:balance">${site.description}</div>`), "title.png");
  const end = await shot(card(site.tagline, `<div style="font-size:23px;font-weight:600;color:#ffb143">${site.repoUrl.replace("https://", "")}</div>`), "end.png");
  await page.close();
  return { title, end };
}

if (!existsSync(join(ROOT, "web", NEXT_DIST, "BUILD_ID"))) { console.error("Build the UI first: npm run demo builds it"); process.exit(1); }
const frameDir = join(work, "frames");
mkdirSync(frameDir, { recursive: true });
const world = await demoWorld({ dir: work, home, path: process.env.PATH });
const server = await startNext(world.ui);
const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
let exit = 0;
try {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.context().addInitScript(installClock, server.url);
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await compose(page, server.url);
  await page.waitForLoadState("networkidle").catch(() => {});
  // Spinners repaint every frame and the GIF stores each changed pixel; a still spinner keeps the file small.
  await page.addStyleTag({ content: ".animate-spin{animation:none!important}" });
  const rec = await recorder(page, frameDir);
  rec.t0 = rec.now();
  await scenario({ page, rec, world });
  await rec.stop();
  const t1 = rec.now();
  const cards = await renderCards(browser, frameDir, rec.captions);
  writeFileSync(join(frameDir, "timeline.json"), JSON.stringify({ t0: rec.t0, t1, frames: rec.frames, cameras: rec.cameras, captions: rec.captions, speeds: rec.speeds, taps: rec.taps, ...cards }));
  console.log(`recorded ${rec.frames.length} frames in ${((rec.frames.at(-1).t - rec.t0) / 1000).toFixed(1)} s`);
  mkdirSync(dirname(args.out), { recursive: true });
  const result = await encode(frameDir, args.out);
  console.log(summary(result));
} catch (err) {
  console.error(err);
  exit = 1;
} finally {
  await browser.close();
  server.close();
  await world.close();
  if (args.keep || exit) console.log("recording kept in " + work);
  else rmSync(work, { recursive: true, force: true });
  process.exit(exit);
}
