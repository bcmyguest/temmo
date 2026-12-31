// Drives the demo workspace through a recording proxy and keeps every API answer and the first frames of each stream.
import http from "node:http";
import { chromium } from "playwright-core";
import { CONVERSATIONS } from "./conversations.mjs";

const KEEP_STREAM_MS = 6000;
const KEEP_STREAM_BYTES = 256 * 1024;
// Query values that change on every load; the shim ignores them when it matches a request.
const VOLATILE = /^(cursor|since|after|seq|nonce|ts|t|now|_)$/;

/** The recording key: path plus the query without volatile parameters, sorted. */
export function recordKey(url) {
  const { pathname, searchParams } = new URL(url, "http://demo.invalid");
  const kept = [...searchParams].filter(([name]) => !VOLATILE.test(name)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return pathname + (kept.length ? "?" + new URLSearchParams(kept).toString() : "");
}

/** Forwards every request to target and records each GET it answers; streams keep their first frames only. */
function startProxy(target) {
  const entries = {};
  const page = { html: "" };
  const statics = {};
  const server = http.createServer((req, res) => {
    const upstream = http.request(new URL(req.url, target), { method: req.method, headers: { ...req.headers, host: new URL(target).host, "accept-encoding": "identity" } }, up => {
      res.writeHead(up.statusCode, up.headers);
      const type = String(up.headers["content-type"] || "");
      const stream = type.includes("text/event-stream");
      const started = Date.now();
      const chunks = [];
      let bytes = 0;
      let recorded = false;
      // Records once, whether the answer ends or the browser drops a stream that never ends.
      const record = () => {
        if (recorded) return;
        recorded = true;
        if (req.method !== "GET") return;
        const body = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/" && !page.html && body.includes("<head")) page.html = body;
        if (req.url !== "/" && !req.url.startsWith("/api/") && !req.url.startsWith("/_next/") && !stream && up.statusCode === 200) statics[req.url.split("?")[0]] = { type, body };
        if (!req.url.startsWith("/api/")) return;
        const key = recordKey(req.url);
        if (stream) {
          if (!entries[key]) entries[key] = { stream: true, status: up.statusCode, frames: body };
        } else if (up.statusCode === 200) {
          entries[key] = { stream: false, status: up.statusCode, type, body };
        }
      };
      up.on("data", chunk => {
        res.write(chunk);
        if (req.method !== "GET" || !(stream ? Date.now() - started < KEEP_STREAM_MS && bytes < KEEP_STREAM_BYTES : true)) return;
        chunks.push(chunk);
        bytes += chunk.length;
      });
      up.on("end", () => {
        res.end();
        record();
      });
      up.on("close", () => {
        res.end();
        record();
      });
      // A browser that drops the request also drops the upstream stream it reads.
      res.on("close", () => {
        up.destroy();
        record();
      });
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.statusCode = 502;
      res.end();
    });
    req.pipe(upstream);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, entries, page, statics,
    close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }),
  })));
}

/** Opens a hash route and waits for its text, then lets the stream settle. */
async function visit(page, base, hash, text) {
  await page.goto(base + "/" + hash, { waitUntil: "load" });
  if (text) await page.getByText(text).first().waitFor({ timeout: 60_000 });
  await page.getByText("Loading conversation").first().waitFor({ state: "detached", timeout: 60_000 });
  await page.waitForTimeout(1500);
}

/** Opens the workspace and visits every screen a visitor can reach; returns the recording. */
export async function capture(fixtureUrl, { root, recordedAt, executablePath }) {
  const proxy = await startProxy(fixtureUrl);
  let browser;
  try {
    browser = await chromium.launch({ executablePath });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto(proxy.url + "/#home", { waitUntil: "load" });
    await page.getByText("Settings page polish").first().waitFor({ timeout: 60_000 });
    // A thread that waits on an approval sits in Decisions, so the lead's chat opens from All threads.
    await page.getByText("All threads").first().click();
    await page.getByText("Checkout retry backoff").first().click();
    // The thread feed omits the lead's rows; its session chat streams them from the project activity view.
    await page.getByText("Checkout lead").first().click();
    await page.getByText("Retries back off and stop after").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    for (const { project, id, first, sessions } of CONVERSATIONS) {
      await visit(page, proxy.url, `#project=${project}&level=thread&thread=${id}`, first);
      // A session chat streams the agent's text and tool steps; the thread feed omits them.
      for (const [name, text] of sessions) {
        await page.keyboard.press("Escape");
        await page.locator("button:not([data-tool-row]):visible", { hasText: name }).first().click();
        await page.getByText(text).first().waitFor({ timeout: 60_000 });
        await visit(page, proxy.url, `#project=${project}&level=thread&thread=${id}`, first);
      }
    }
    await visit(page, proxy.url, "#home", "Open Decisions");
    await page.getByText("Open Decisions").first().click();
    await page.getByText("git push -u origin checkout-retry").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    for (const project of ["harbor-web", "harbor-api"]) {
      await visit(page, proxy.url, `#project=${project}`, null);
      await page.locator("button, a, [role=tab]").filter({ hasText: /^Tasks/ }).first().click();
      await page.getByText("Backlog").first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      await page.locator("button, a, [role=tab]").filter({ hasText: /^PRs|^Pull/ }).first().click();
      await page.waitForTimeout(1500);
    }
  } finally {
    // Closed on failure too: an open proxy server keeps the build process alive.
    await browser?.close();
    await proxy.close();
  }
  const { entries, page, statics } = proxy;
  return { recordedAt, root, html: page.html, entries, statics };
}
