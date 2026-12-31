// Drives the demo workspace through a recording proxy and keeps every API answer and the first frames of each stream.
import http from "node:http";
import { chromium } from "playwright-core";
import { COMPARED } from "./comparison.mjs";
import { CONVERSATIONS, PROJECTS } from "./conversations.mjs";

const KEEP_STREAM_MS = 6000;
const KEEP_STREAM_BYTES = 256 * 1024;
const QUIET_MS = 300;
const LANES = 4;
const SETTLE_LIMIT_MS = 30_000;
// Query values that change on every load; the shim ignores them when it matches a request.
const VOLATILE = /^(cursor|since|after|seq|nonce|ts|t|now|rev|fresh|_)$/;
// POSTs that read, or in the case of compare ask for checks and a review that are done; the shim answers them from the recording by their body.
const READS = /^\/api\/(models|commands|compare)$/;
const DIFF_HEADERS = ["x-diff-head", "x-diff-base", "x-diff-at", "x-diff-caveats"];
const PANEL = ["diff", "pr", "subagents", "tasks", "raw"];
const SIZES = [{ width: 390, height: 844 }, { width: 1280, height: 900 }];

/** The recording key: path plus the query without volatile parameters, sorted. */
export function recordKey(url) {
  const { pathname, searchParams } = new URL(url, "http://demo.invalid");
  const kept = [...searchParams].filter(([name]) => !VOLATILE.test(name)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return pathname + (kept.length ? "?" + new URLSearchParams(kept).toString() : "");
}

/** Forwards every request to target and records each GET it answers; streams keep their first frames only. answers holds bodies served in the target's place. */
function startProxy(target, answers) {
  const entries = Object.fromEntries(Object.entries(answers).map(([key, body]) => [key, { stream: false, status: 200, type: "application/json", body: JSON.stringify(body) }]));
  const page = { html: "" };
  const statics = {};
  const server = http.createServer((req, res) => {
    const key = recordKey(req.url);
    if (req.method === "GET" && Object.hasOwn(answers, key)) {
      res.writeHead(200, { "content-type": "application/json" }).end(entries[key].body);
      return;
    }
    const sent = [];
    req.on("data", chunk => sent.push(chunk));
    // The server refuses a POST whose origin is not its own.
    const origin = req.headers.origin ? { origin: new URL(target).origin } : {};
    const upstream = http.request(new URL(req.url, target), { method: req.method, headers: { ...req.headers, ...origin, host: new URL(target).host, "accept-encoding": "identity" } }, up => {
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
        const body = Buffer.concat(chunks).toString("utf8");
        if (req.method === "POST" && READS.test(req.url) && up.statusCode === 200) entries[`POST ${req.url} ${Buffer.concat(sent)}`] = { stream: false, status: 200, type, body };
        if (req.method !== "GET") return;
        if (req.url === "/" && !page.html && body.includes("<head")) page.html = body;
        if (req.url !== "/" && !req.url.startsWith("/api/") && !req.url.startsWith("/_next/") && !stream && up.statusCode === 200) statics[req.url.split("?")[0]] = { type, body };
        if (!req.url.startsWith("/api/")) return;
        if (stream) {
          // The longest recording wins: a page left early has only the first frames.
          if (up.statusCode === 200 && !(entries[key]?.frames.length >= body.length)) entries[key] = { stream: true, status: 200, frames: body };
        } else if (up.statusCode === 200) {
          const headers = Object.fromEntries(DIFF_HEADERS.filter(name => up.headers[name]).map(name => [name, String(up.headers[name])]));
          entries[key] = { stream: false, status: 200, type, body, ...(Object.keys(headers).length ? { headers } : {}) };
        }
      };
      up.on("data", chunk => {
        res.write(chunk);
        if (!(stream ? Date.now() - started < KEEP_STREAM_MS && bytes < KEEP_STREAM_BYTES : true)) return;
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

/** Reads behind the menu, the settings page and the new-thread pickers, asked for directly. */
const MENU_READS = ["fallbacks", "limit-action", "host-starts", "previews", "permission-default", "auto-merge",
  ...PROJECTS.flatMap(project => [`thread-watch?project=${project}`, ...["branches", "worktrees"].map(kind => `refs?project=${project}&kind=${kind}&q=`)])];

/** Every address a visitor can reach by taps, as hashes; sessions come from the recorded threads. */
function routes(sessions) {
  const each = (make) => PROJECTS.flatMap(make);
  return [
    "#home", "#inbox", "#level=threads", "#level=projects", "#level=pull-requests", "#level=settings",
    ...each(project => [`#project=${project}`, ...["threads", "pull-requests", "factory", "patterns", "compactions", "session", "tasks"].map(level => `#level=${level}&project=${project}`)]),
    ...CONVERSATIONS.map(({ project, id }) => `#project=${project}&level=thread&thread=${id}`),
    ...CONVERSATIONS.filter(({ id }) => id === COMPARED).flatMap(({ project, id }) => ["compare", "code"].map(tab => `#project=${project}&level=thread&thread=${id}&tab=${tab}`)),
    ...sessions.flatMap(({ project, address }) => {
      const chat = `#project=${project}&level=session&harness=${address.split("#")[0]}&session=${encodeURIComponent(address)}`;
      return [chat, ...PANEL.map(tab => `${chat}&tab=${tab}`)];
    }),
  ];
}

/** A page with visit(hash) and press(locator); both return once nothing it asked for is open and no loading line shows. */
async function openLane(browser, base, viewport) {
  const phone = viewport.width < 768;
  const page = await browser.newPage({ viewport, isMobile: phone, hasTouch: phone });
  // Opening a thread marks it read; the recording must keep the sample's unread threads.
  await page.route("**/api/thread", route => (/"op":"seen"/.test(route.request().postData()) ? route.fulfill({ json: {} }) : route.continue()));
  const open = new Set();
  let last = Date.now();
  const done = request => { open.delete(request); last = Date.now(); };
  page.on("request", request => { open.add(request); last = Date.now(); });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  // An event stream never finishes, so an answer counts from its headers.
  page.on("response", response => done(response.request()));
  const settle = async () => {
    const limit = Date.now() + SETTLE_LIMIT_MS;
    while (open.size > 0 || Date.now() - last < QUIET_MS || await page.evaluate(() => /Loading\b/.test(document.body.innerText))) {
      if (Date.now() > limit) throw new Error(`the page did not settle at ${page.url()}, open: ${[...open].map(request => request.url()).join(" ") || (await page.evaluate(() => document.body.innerText.match(/.*Loading.*/)?.[0]))}`);
      await page.waitForTimeout(QUIET_MS / 3);
    }
  };
  return {
    page,
    async visit(hash) {
      await page.goto("about:blank");
      open.clear();
      await page.goto(base + "/" + hash, { waitUntil: "load" });
      await settle();
    },
    async press(locator) {
      for (const item of await locator.all()) if (await item.isVisible()) { await item.click(); await settle(); }
    },
    async type(locator, text) {
      if (await locator.isVisible()) { await locator.fill(text); await settle(); }
    },
  };
}

/** Opens one address and the parts of it that ask for more once pressed. */
async function record({ page, visit, press, type }, hash) {
  await visit(hash);
  if (hash.includes("level=pull-requests")) await press(page.locator("summary", { hasText: /^Diff$/ }));
  if (hash.includes("level=factory")) await press(page.getByRole("button", { name: /^Factory settings for/ }));
  if (hash === "#level=projects") await press(page.getByRole("button", { name: "Open a repo" }));
  const [, project] = hash.match(/^#level=threads&project=(.+)$/) || [];
  if (project) {
    // The project's own menu: More on a phone, the project switcher on a desktop.
    await press(page.getByRole("button", { name: "More for " + project }).or(page.getByRole("complementary").getByRole("button", { name: new RegExp(`^${project}(,|$)`) })));
    await press(page.getByRole("menuitem", { name: "Project info" }));
  }
  if (hash.includes("&task=")) await press(page.getByRole("button", { name: "View the diff" }));
  // Slash commands are asked for when the composer holds a slash.
  if (!/level=(?!thread&|session&)|tab=/.test(hash)) await type(page.locator("#composer"), "/");
}

/** Opens the workspace and visits every screen a visitor can reach at a phone and a desktop width; returns the recording. */
export async function capture(fixtureUrl, { recordedAt, sessions, tasks, answers, executablePath }) {
  const proxy = await startProxy(fixtureUrl, answers);
  let browser;
  try {
    for (const path of MENU_READS) {
      const answer = await fetch(`${proxy.url}/api/${path}`, { headers: { origin: fixtureUrl } });
      if (!answer.ok) throw new Error(`/api/${path} answered ${answer.status}`);
      await answer.text();
    }
    browser = await chromium.launch({ executablePath });
    const hashes = [...routes(sessions), ...tasks.map(({ project, id }) => `#project=${project}&level=tasks&task=${id}`)];
    // Alone: the server shares one state between open Home pages, and one without progress posts would empty this list.
    const first = await openLane(browser, proxy.url, SIZES[0]);
    await first.visit("#progress");
    await first.page.close();
    for (const viewport of SIZES) {
      const left = [...hashes];
      await Promise.all(Array.from({ length: LANES }, async () => {
        const lane = await openLane(browser, proxy.url, viewport);
        while (left.length) await record(lane, left.shift());
        await lane.page.close();
      }));
    }
  } finally {
    // Closed on failure too: an open proxy server keeps the build process alive.
    await browser?.close();
    await proxy.close();
  }
  const { entries, page, statics } = proxy;
  return { recordedAt, html: page.html, entries, statics };
}
