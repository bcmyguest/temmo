// Search messages in the browser (docs/phone-ui.md "Search messages"): the box, its results, and the chat a result opens.
// TEMMO_SHOTS names a folder that receives a screenshot of each step.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic, threadTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const SIZES = [{ width: 360, height: 740 }, { width: 1024, height: 768 }];

test("a search finds a thread's old post and opens the thread scrolled to it", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const thread = fixture.threads.find(item => item.title === "UI redesign");
  const [peer, session] = thread.sessions[0].split("#");
  const topic = threadTopic(fixture.project, thread.id);
  const post = body => fixture.inject(topic, JSON.stringify({ v: 1, kind: "msg", from: peer, session, to: `thread:${thread.id}`, threadId: thread.id, body }));
  for (let at = 0; at < 30; at++) post("Earlier step " + at);
  post("The composer drops its zebrafish focus ring after a resize");
  for (let at = 0; at < 30; at++) post("Later step " + at);
  fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "all", body: "Ask about the zebrafish at lunch" }));
  fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "msg", from: "runner", to: "all", body: "Pangolin run finished" }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const viewport of SIZES) for (const colorScheme of ["light", "dark"]) {
    const phone = viewport.width < 768;
    const page = await browser.newPage({ viewport, colorScheme, hasTouch: phone, isMobile: phone });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const shot = name => process.env.TEMMO_SHOTS && page.screenshot({ path: path.join(process.env.TEMMO_SHOTS, `${name}-${viewport.width}-${colorScheme}.png`) });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    await page.getByText("Ask about the zebrafish").waitFor();
    if (phone) await page.getByRole("button", { name: "Threads", exact: true }).click();
    const opener = page.getByRole("button", { name: "Search messages" });
    await opener.waitFor();
    if (phone) assert.ok((await opener.boundingBox()).height >= 44, "a touch target of 44 px");
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Search messages" });
    const box = dialog.getByRole("searchbox");
    await box.fill("qqqq");
    await dialog.getByText("No message holds qqqq.").waitFor();
    await box.fill("pangolin");
    assert.match(await dialog.getByRole("button", { name: /Pangolin run/ }).textContent(), /runner/);
    await box.fill("zebraf");
    await dialog.getByText("2 matches.").waitFor();
    const hit = dialog.getByRole("button", { name: /composer drops/ });
    assert.equal(await hit.locator("mark").textContent(), "zebrafish");
    assert.match(await hit.textContent(), /UI redesign.*ago|UI redesign.*just now/);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), colorScheme === "dark");
    await shot("results");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
    if (phone) await hit.tap(); else await hit.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("heading", { level: 1, name: "UI redesign" }).waitFor();
    const found = page.locator("[data-found]");
    await found.waitFor();
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-found"));
    // Settle two frames: a late resize must not pull the list back to its end.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const inView = await found.evaluate(row => { const a = row.getBoundingClientRect(); const b = row.closest(".overflow-y-auto").getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; });
    assert.ok(inView, "the message is on screen");
    assert.match(await found.textContent(), /zebrafish focus ring/);
    await shot("found");
    await page.getByRole("button", { name: "Show latest" }).click();
    await found.waitFor({ state: "detached" });
    await page.getByText("Later step 29").waitFor();
    assert.doesNotMatch(page.url(), /at=/);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
