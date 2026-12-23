// Home and every other view that is not a chat open at the top with live-sized content; a chat opens at its newest message.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic, sessionLabel } from "../lib/config.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const IDLE = 600, PRS = 11, QUESTIONS = 12, POSTS = 60;
const VIEWS = { home: "level=home", decisions: "level=inbox", progress: "level=progress", sessions: "level=session", history: "level=compactions", prs: "level=pull-requests" };

const pr = number => ({ number, title: "Old change " + number, url: "https://example.test/pull/" + number, branch: "feat/old-" + number, headSha: "a".repeat(40),
  additions: 10, deletions: 2, task: null, approved: false, checks: "success", gate: { merge: false, reason: "auto-merge is off on this machine" }, project: "jev-debugger", repo: "acme/jev-debugger" });

for (const [size, options] of Object.entries({
  phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  wide: { viewport: { width: 1440, height: 900 } },
})) test("views open at the top, and a chat at its newest message: " + size, browserTest, async (t) => {
  const fixture = await phoneFixture({ homeSessions: true, threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const now = Date.now();
  for (let index = 0; index < IDLE; index++) {
    const id = "claude#" + sessionLabel("idle-" + index);
    writeState(join(fixture.stateDir, fixture.project, "registry", id + ".json"), { id, sessionId: "idle-" + index, name: "Idle " + index, cwd: "/tmp", harness: "claude", seenAt: now - 3600_000 - index * 1000 });
  }
  const at = new Date(now).toISOString();
  for (let index = 0; index < QUESTIONS; index++) fixture.inject(broadcastTopic(fixture.project), `Question from ${fixture.address}\n\nQuestion number ${index}?\n\nReply in this topic: reply ${String(index).padStart(12, "0")} YOUR ANSWER`);
  for (let index = 0; index < POSTS; index++) {
    fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "msg", from: "claude", session: fixture.address.split("#")[1], to: "all", ts: at, body: "Post number " + index, ...(index % 2 ? { progress: true } : {}) }));
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  // Each load is a fresh page: the operator opens the app, and nothing is saved yet.
  async function load(hash, open) {
    const context = await browser.newContext(options);
    await context.addInitScript(() => localStorage.setItem("temmo:show-inactive", "true"));
    const page = await context.newPage();
    // The PR list arrives after the sessions, as gh answers slowly.
    await page.route(/\/api\/pr-flow(\?|$)/, async route => {
      await new Promise(done => setTimeout(done, 1500));
      await route.fulfill({ json: { prs: Array.from({ length: PRS }, (_, index) => pr(index + 1)), repos: [{ project: "jev-debugger", repo: "acme/jev-debugger", base: "main" }], enabled: false } });
    });
    if (!open) await context.addInitScript(() => localStorage.removeItem("temmo:show-inactive"));
    await page.goto(fixture.url + "/#" + hash);
    return page;
  }
  const position = page => page.evaluate(() => {
    const list = [...document.querySelectorAll("main *")].filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.clientHeight > 200)
      .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    // Before the first state frame no list is mounted.
    if (!list) return { top: 0, height: 0, screen: 0 };
    return { top: list.scrollTop, height: list.scrollHeight, screen: list.clientHeight };
  });
  /** The position once the content has kept one height for a second. */
  async function settled(page) {
    let last = await position(page), still = 0;
    for (const deadline = Date.now() + 20_000; (still < 10 || !last.height) && Date.now() < deadline;) {
      await page.waitForTimeout(100);
      const next = await position(page);
      still = next.height === last.height && next.top === last.top ? still + 1 : 0;
      last = next;
    }
    return last;
  }

  for (const [name, hash] of Object.entries(VIEWS)) {
    // Every inactive card shown fills Home and the Sessions list.
    const open = name === "home" || name === "sessions";
    const page = await load(hash + (["home", "decisions", "progress"].includes(name) ? "" : "&project=" + fixture.project), open);
    if (name === "home") await page.getByText("Pull requests · 11 open").waitFor();
    if (name === "prs") await page.getByText("#11 Old change 11").waitFor();
    const seen = await settled(page);
    await page.context().close();
    t.diagnostic([size, name, JSON.stringify(seen)].join(" "));
    assert.ok(seen.height > seen.screen * 1.2, name + " holds more than one screen: " + JSON.stringify(seen));
    assert.equal(seen.top, 0, name + " opens at the top: " + JSON.stringify(seen));
  }

  const page = await load("project=" + fixture.project + "&level=project", true);
  await page.getByText("Post number " + (POSTS - 2), { exact: true }).waitFor();
  const chat = await settled(page);
  assert.ok(chat.height > chat.screen * 1.2, "the chat holds more than one screen: " + JSON.stringify(chat));
  assert.ok(chat.height - chat.screen - chat.top <= 2, "a chat opens at its newest message: " + JSON.stringify(chat));

  // A position the operator left is restored, on Home and on a Sessions list.
  for (const hash of ["level=home", "level=session&project=" + fixture.project]) {
    await page.evaluate(next => { location.hash = next; }, hash);
    await page.getByRole("button", { name: /^Hide \d+ inactive/ }).waitFor();
    assert.equal((await settled(page)).top, 0, hash + " opens at the top after a chat");
    await page.evaluate(() => { document.querySelector('[role="log"] > div').scrollTop = 1500; });
    await settled(page);
    await page.evaluate(next => { location.hash = next; }, "project=" + fixture.project + "&level=project");
    await page.getByText("Post number " + (POSTS - 2), { exact: true }).waitFor();
    await page.evaluate(next => { location.hash = next; }, hash);
    await page.getByRole("button", { name: /^Hide \d+ inactive/ }).waitFor();
    assert.equal((await settled(page)).top, 1500, hash + " restores its saved position");
  }
});
