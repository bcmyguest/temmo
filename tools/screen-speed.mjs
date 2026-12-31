// Times every operator screen in a real browser: tap to first real content, and tap to settled.
//   node tools/screen-speed.mjs --base http://127.0.0.1:8795 --project <name> [--thread <id>] [--session <address>]
//     --rounds 20         samples per screen and way of opening it (a round is one fresh tab)
//     --cold 5            page loads straight onto each screen, in a fresh browser profile
//     --screens home,prs  only these screens; the default is all of them
//     --width 390         window width; below 768 it is a touch phone
//     --cpu 4 --rtt 40    slows the browser's CPU and adds network delay, as a phone on a private network has
//     --cap 5000          stops waiting for settled this long after content; the table then shows the cap
//     --without-prs       answers Home's PR list in the browser, to time the other screens apart from it
//   SCREEN_LIMIT_MS=120000 waits that long for content; a screen that never shows any counts as the limit
//     --out runs.jsonl    appends every sample; --spans spans.jsonl joins the server's spans (tools/screen-trace.mjs)
// It only reads: it opens screens and sheets and presses nothing that starts, sends, saves or lands.
import { appendFileSync, readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { findChromium } from "./ui-screens.mjs";

const TIMEOUT_MS = Number(process.env.SCREEN_LIMIT_MS) || 30_000;
const RETURN_MS = 500;
const PRESS_MS = 5000;
const LOADING = "[data-loading], [aria-busy=true]";
const QUIET_FRAMES = 3;

const section = name => `section[aria-label="${name}"]`;
const MESSAGE = "main [data-message-id]";
/** name: [hash, what counts as real content, "wide" or "phone" when only one of them has the screen]. */
const SCREENS = ({ at, thread, session }) => ({
  home: ["home", "main [data-session], main [data-fleet-thread], main [data-since]"],
  decisions: ["inbox", section("Decisions")],
  progress: ["progress", section("Recent progress")],
  projects: ["level=projects", "[data-project-row]", "phone"],
  threads: ["level=threads", "main [data-fleet-thread]", "phone"],
  "project-threads": [`level=threads&${at}`, "main [data-section] [aria-expanded], main [data-thread]", "phone"],
  settings: ["level=settings", "[data-settings-group]"],
  prs: ["level=pull-requests", section("PR flow")],
  "project-prs": [`level=pull-requests&${at}`, section("PR flow")],
  factory: [`${at}&level=factory`, section("Up next")],
  "project-chat": [`${at}&level=project`, MESSAGE],
  tasks: [`${at}&level=tasks`, "main [data-agenda-group], main [data-task-column]"],
  teams: [`${at}&level=patterns`, "main [role=link]"],
  history: [`${at}&level=compactions`, section("History")],
  sessions: [`${at}&level=session`, "main [data-group]"],
  ...(thread && { thread: [`${at}&level=thread&thread=${thread}`, MESSAGE] }),
  ...(session && Object.fromEntries(["activity", "subagents", "raw", "diff", "pr", "tasks"].map(tab =>
    [tab === "activity" ? "session" : "session-" + tab, [session + (tab === "activity" ? "" : "&tab=" + tab), "main [data-agent]"]]))),
});
/** name: [the screen it opens from, the control to press (a list is pressed in turn, the last one timed), what counts as real content, "wide" or "phone"]. */
const SHEETS = ({ project }) => ({
  "search sheet": ["home", 'button:has-text("Search messages"), [aria-label="Search messages"]', "[role=dialog] input"],
  "new thread": ["project-chat", `[aria-label="New thread in ${project}"], [aria-label="New thread"]`, "#new-agent-prompt"],
  "thread picker": ["project-chat", [`[aria-label="New thread in ${project}"], [aria-label="New thread"]`, '[aria-label^="Thread: "]'], "[role=dialog] [role=option]"],
  "factory settings": ["factory", `[aria-label="Factory settings for ${project}"]`, '[aria-label="Factory state"]'],
  "open repository": ["home", 'button:has-text("Open a repo"), button:has-text("Open repo")', "[role=dialog] input", "wide"],
  "project info": ["project-chat", [`[aria-label="More for ${project}"]`, '[role=menuitem]:has-text("Project info")'], "[role=dialog] dl", "wide"],
  "session details": ["session", "[data-session-facts]", "[role=dialog]"],
});

const { values: opt } = parseArgs({ options: {
  base: { type: "string", default: "http://127.0.0.1:8795" }, project: { type: "string" }, thread: { type: "string" }, session: { type: "string" },
  rounds: { type: "string", default: "20" }, cold: { type: "string", default: "0" }, screens: { type: "string" }, width: { type: "string", default: "1280" },
  cpu: { type: "string", default: "1" }, rtt: { type: "string", default: "0" }, cap: { type: "string", default: "5000" }, out: { type: "string" }, spans: { type: "string" }, "without-prs": { type: "boolean", default: false }, label: { type: "string", default: "" },
} });
if (!opt.project) throw new Error("--project names the project whose screens are timed");

/** Runs in the page: counts reads in flight, marks each with the open's trace, and watches frames until a screen settles. */
function watchPage() {
  const state = window.__speed = { reads: 0, sent: 0, trace: "" };
  const real = window.fetch;
  const hex = bytes => [...crypto.getRandomValues(new Uint8Array(bytes))].map(n => n.toString(16).padStart(2, "0")).join("");
  state.newTrace = () => { state.sent = 0; state.reads = 0; return state.trace = hex(16); };
  state.newTrace();
  window.fetch = async (input, init = {}) => {
    const trace = state.trace, mine = () => trace === state.trace;
    const headers = new Headers(init.headers);
    headers.set("traceparent", `00-${trace}-${hex(8)}-01`);
    state.reads += 1; state.sent += 1;
    let open = true;
    // A read an earlier screen left behind does not hold this one.
    const done = () => { if (open && mine()) state.reads -= 1; open = false; };
    try {
      const response = await real(input, { ...init, headers });
      if (!String(input).startsWith("/api/events") || !response.body) { response.clone().arrayBuffer().then(done, done); return response; }
      // A stream stays open; its read is over once its first state has arrived.
      const [shown, counted] = response.body.tee();
      const reader = counted.getReader(), text = new TextDecoder();
      (async () => { for (let seen = ""; mine();) { const { value, done: end } = await reader.read(); if (end) break; seen = seen.slice(-40) + text.decode(value, { stream: true }); if (seen.includes("STATE_SNAPSHOT")) break; } })().then(done, done).finally(() => reader.cancel().catch(() => {}));
      return new Response(shown, { status: response.status, headers: response.headers });
    } catch (error) { done(); throw error; }
  };
  state.until = (content, loading, from, quiet, limit, cap) => new Promise(resolve => {
    let first = 0, still = 0, settled = 0;
    const busy = () => [...document.querySelectorAll(loading)].some(node => node.checkVisibility())
      || [...document.querySelectorAll("main p, [role=status], [role=dialog] p")].some(node => /^Loading\b/.test(node.textContent) && node.checkVisibility());
    const frame = () => {
      const now = performance.now(), node = [...document.querySelectorAll(content)].some(item => item.checkVisibility()), waiting = busy();
      if (node && !waiting) first ||= now;
      if (first && !waiting && state.reads <= 0) { settled ||= now; still += 1; } else { settled = 0; still = 0; }
      if (still >= quiet || now - from > limit || (first && now - first > cap)) return resolve({ from: Math.round(performance.timeOrigin + from), content: first ? first - from : null, settled: settled ? settled - from : null, held: settled ? undefined : !node ? "no content" : waiting ? "loading mark" : state.reads + " reads open", hash: settled ? undefined : location.hash.replace(/=[^&]*#?/g, "="), reads: state.sent, trace: state.trace });
      requestAnimationFrame(frame);
    };
    frame();
  });
}

const wide = Number(opt.width) >= 768;
const at = "project=" + encodeURIComponent(opt.project);
const harness = opt.session?.split("#")[0].split("--").at(-1);
const names = { at, project: opt.project, thread: opt.thread, session: opt.session && `${at}&level=session&harness=${harness}&session=${encodeURIComponent(opt.session)}` };
const chosen = opt.screens?.split(",");
const fits = ([name, spec]) => (!chosen || chosen.includes(name)) && spec.at(-1) !== (wide ? "phone" : "wide");
const screens = SCREENS(names), sheets = SHEETS(names), samples = [];
const chromePath = findChromium();
if (!chromePath) throw new Error("no Chromium: set CHROME_PATH");
const browser = await chromium.launch({ executablePath: chromePath });

async function tab() {
  const context = await browser.newContext({ viewport: { width: Number(opt.width), height: wide ? 800 : 844 }, isMobile: !wide, hasTouch: !wide });
  const page = await context.newPage();
  await page.addInitScript(watchPage);
  if (opt["without-prs"]) await page.route("**/api/pr-*", route => route.fulfill({ json: { prs: [], repos: [], enabled: false } }));
  const cdp = await context.newCDPSession(page);
  if (Number(opt.cpu) > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(opt.cpu) });
  if (Number(opt.rtt)) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: Number(opt.rtt), downloadThroughput: 2.5e6, uploadThroughput: 1.25e6 });
  }
  return { page, close: () => context.close() };
}

function keep(name, way, result) {
  const sample = { label: opt.label, width: Number(opt.width), name, way, ...result, load: loadavg()[0], at: Date.now() };
  samples.push(sample);
  if (opt.out) appendFileSync(opt.out, JSON.stringify(sample) + "\n");
}

// `cap`: how long after content to keep waiting for settled; a return to Home does not wait for its PR list.
const settle = (page, content, start, cap = Number(opt.cap)) => page.evaluate(([selector, loading, quiet, limit, cap, begin]) => {
  const from = begin === "load" ? 0 : performance.now();
  if (begin !== "load") window.__speed.newTrace();
  if (begin === "back") history.back();
  else if (begin !== "load" && begin !== "now") location.hash = begin;
  // The old screen is still on the page until the router has moved.
  return new Promise(resolve => requestAnimationFrame(() => resolve())).then(() => window.__speed.until(selector, loading, from, quiet, limit, cap));
}, [content, LOADING, QUIET_FRAMES, TIMEOUT_MS, cap, start]);

async function round() {
  const { page, close } = await tab();
  await page.goto(opt.base + "/#home");
  await settle(page, screens.home[1], "load");
  for (const [name, [hash, content]] of Object.entries(screens).filter(fits)) {
    if (name === "home") continue;
    keep(name, "first", await settle(page, content, hash));
    keep("home", "back", await settle(page, screens.home[1], "back", RETURN_MS));
    keep(name, "again", await settle(page, content, hash));
    await settle(page, screens.home[1], "home", RETURN_MS);
  }
  for (const [name, [from, press, content]] of Object.entries(sheets).filter(fits)) {
    await settle(page, screens[from][1], screens[from][0]);
    const presses = [press].flat().map(selector => page.locator(selector).filter({ visible: true }).first()), button = presses.pop();
    for (const before of presses) await before.click({ timeout: PRESS_MS }).catch(() => {});
    if (!await button.waitFor({ timeout: PRESS_MS }).then(() => true, () => false)) { console.error(`${name}: no control to press`); continue; }
    await page.evaluate(() => window.__speed.newTrace());
    const opened = settle(page, content, "now");
    await button.click();
    keep(name, "open", await opened);
    await page.keyboard.press("Escape");
  }
  await close();
}

for (let i = 0; i < Number(opt.rounds); i += 1) await round();
for (let i = 0; i < Number(opt.cold); i += 1) for (const [name, [hash, content]] of Object.entries(screens).filter(fits)) {
  const { page, close } = await tab();
  await page.goto(opt.base + "/#" + hash, { waitUntil: "commit" });
  keep(name, "cold", await settle(page, content, "load"));
  await close();
}
await browser.close();

const at_ = (sorted, share) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]) : "-";
const spans = opt.spans ? readFileSync(opt.spans, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(span => span.kind === "server") : [];
const byTrace = Map.groupBy(spans, span => span.trace);
console.log("| Screen | Opened | n | content p50 | p95 | p99 | settled p50 | p95 | p99 | reads | KB | load |\n|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|");
for (const [key, group] of [...Map.groupBy(samples, item => item.name + " | " + item.way)].sort()) {
  const sorted = field => group.map(item => item[field] ?? (field === "settled" && item.content !== null ? item.content + Number(opt.cap) : TIMEOUT_MS)).sort((a, b) => a - b);
  const kb = group.map(item => (byTrace.get(item.trace) || []).reduce((sum, span) => sum + span.bytes, 0) / 1024).sort((a, b) => a - b);
  const content = sorted("content"), settled = sorted("settled");
  console.log(`| ${key} | ${group.length} | ${[0.5, 0.95, 0.99].map(share => at_(content, share)).join(" | ")} | ${[0.5, 0.95, 0.99].map(share => at_(settled, share)).join(" | ")} | ${at_(sorted("reads"), 0.5)} | ${at_(kb, 0.5)} | ${(group.reduce((sum, item) => sum + item.load, 0) / group.length).toFixed(1)} |`);
}
