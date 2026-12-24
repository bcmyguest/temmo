// Long pages open where the operator left them, on Back and after a reload, and Tasks keeps its view.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic, sessionLabel } from "../lib/config.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { settled } from "./helpers/settled.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const DOWN = 500, PRS = 40, QUESTIONS = 12, POSTS = 60, IDLE = 60;
const VIEWS = { decisions: "level=inbox", progress: "level=progress", history: "project=jev-debugger&level=compactions", prs: "level=pull-requests", tasks: "project=jev-debugger&level=tasks" };

const pr = number => ({ number, title: "Old change " + number, url: "https://example.test/pull/" + number, branch: "feat/old-" + number, headSha: "a".repeat(40),
  additions: 10, deletions: 2, task: null, approved: false, checks: "success", gate: { merge: false, reason: "auto-merge is off on this machine" }, project: "jev-debugger", repo: "acme/jev-debugger" });

for (const [size, options] of Object.entries({
  phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  wide: { viewport: { width: 1440, height: 900 } },
})) test("Back and reload keep the place on long pages: " + size, browserTest, async (t) => {
  const fixture = await phoneFixture({ homeSessions: true, threads: true, kanban: true });
  t.after(() => fixture.close());
  for (let index = 0; index < IDLE; index++) {
    const id = "claude#" + sessionLabel("idle-" + index);
    writeState(join(fixture.stateDir, fixture.project, "registry", id + ".json"), { id, sessionId: "idle-" + index, name: "Idle " + index, cwd: "/tmp", harness: "claude", seenAt: Date.now() - 3600_000 - index * 1000 });
  }
  for (let index = 0; index < QUESTIONS; index++) fixture.inject(broadcastTopic(fixture.project), `Question from ${fixture.address}\n\nQuestion number ${index}?\n\nReply in this topic: reply ${String(index).padStart(12, "0")} YOUR ANSWER`);
  for (let index = 0; index < POSTS; index++) fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "msg", from: "claude", session: fixture.address.split("#")[1], to: "all", ts: new Date().toISOString(), body: "Post number " + index, progress: true }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // The PR list arrives after its page, as gh answers slowly.
  await page.route(/\/api\/pr-flow(\?|$)/, async route => {
    await new Promise(done => setTimeout(done, 500));
    await route.fulfill({ json: { prs: Array.from({ length: PRS }, (_, index) => pr(index + 1)), repos: [{ project: "jev-debugger", repo: "acme/jev-debugger", base: "main" }], enabled: false } });
  });

  // The tallest scrolling box in the page, and the row at its top edge without its age, which keeps counting.
  const place = () => page.evaluate(() => {
    const box = [...document.querySelectorAll("main *")].filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.clientHeight > 200)
      .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
    if (!box) return { top: 0, room: 0, row: "" };
    const edge = box.getBoundingClientRect().top;
    const row = [...box.querySelectorAll("li, article, section, p")].find(node => !node.querySelector("li, article, section, p") && node.getBoundingClientRect().top >= edge);
    return { top: Math.round(box.scrollTop), room: box.scrollHeight - box.clientHeight, row: row?.textContent.replace(/\d+[smhd]\b|just now/g, "").slice(0, 40) || "" };
  });
  const until = async (check, what) => {
    let last;
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await page.waitForTimeout(50)) if (check(last = await place())) return last;
    assert.fail(what + ": " + JSON.stringify(last));
  };
  const near = left => at => Math.abs(at.top - left.top) <= 2 && at.row === left.row;
  const scrollDown = async name => {
    await until(at => at.room >= DOWN, name + " is long");
    // Late rows can move the box, so scroll until it stays.
    await page.waitForTimeout(500);
    await page.evaluate(down => {
      const box = [...document.querySelectorAll("main *")].filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.clientHeight > 200)
        .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
      box.scrollTop = down;
    }, DOWN);
    await page.waitForTimeout(500);
    return place();
  };
  for (const [name, hash] of Object.entries(VIEWS)) {
    await page.goto(fixture.url + "/#" + hash);
    if (name === "tasks") {
      if (options.isMobile) await page.getByRole("button", { name: "View: Agenda" }).click();
      const board = page.getByRole(options.isMobile ? "menuitemradio" : "button", { name: "Board", exact: true });
      await settled(board);
      await board.click();
    }
    const left = await scrollDown(name);
    assert.ok(left.top > 100 && left.row, name + " scrolled: " + JSON.stringify(left));
    await page.evaluate(() => { location.hash = "level=home"; });
    await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
    await page.goBack();
    await until(near(left), name + " after Back, left at " + JSON.stringify(left));
    await page.reload();
    await until(near(left), name + " after a reload, left at " + JSON.stringify(left));
  }

  // Tasks came back on the Board; its columns and a task page keep their own places.
  if (options.isMobile) await page.getByRole("button", { name: "View: Board" }).waitFor();
  else assert.equal(await page.getByRole("button", { name: "Board", exact: true }).getAttribute("aria-pressed"), "true");
  const board = await place();
  await page.evaluate(() => { location.hash = "project=jev-debugger&level=tasks&task=open-3"; });
  await page.getByRole("button", { name: "Back to tasks" }).click();
  await until(near(board), "the board after a task page, left at " + JSON.stringify(board));
  assert.deepEqual(errors, []);
});
