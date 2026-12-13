// Project chat shows who is listening and who has seen each post, on desktop and phone (task project-chat-show-which-agents-are-liste).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
// Set TEMMO_SCREENSHOTS to a directory to keep the open seen-by list at both widths.
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";

test("project chat lists listening agents and opens each post's seen-by list", browserTest, async (t) => {
  const { broadcastTopic, receiptsTopic } = await import("../lib/config.ts");
  const { receiptMessages } = await import("../lib/receipts.ts");
  const fixture = await phoneFixture({ inactive: true });
  t.after(() => fixture.close());
  const reader = fixture.address;
  const [peer, session] = reader.split("#");
  const post = async body => (await fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "msg", from: "codex", to: "all", body, ts: new Date().toISOString() }))).id;
  const read = await post("Layout pass is ready for review");
  const unread = await post("Nobody has read this one");
  assert.ok(read && unread, "the bus returned post ids");
  for (const message of receiptMessages({ peer, session }, [read], new Date().toISOString())) await fixture.inject(receiptsTopic(fixture.project), message);

  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const viewport of [{ width: 1280, height: 860 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");

    const listening = page.getByRole("button", { name: /listening/ });
    await listening.waitFor();
    assert.match(await listening.innerText(), /^\d+ listening$/);
    await listening.click();
    const panel = page.getByRole("dialog", { name: "Listening to project chat" });
    await panel.waitFor();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });

    const seen = page.locator(`[data-message-id="${read}"]`).getByRole("button", { name: "Seen by 1 agent" });
    await seen.waitFor();
    assert.equal(await page.locator(`[data-message-id="${unread}"]`).getByText("Not seen yet").count(), 1);
    await seen.focus();
    await page.keyboard.press("Enter");
    const list = page.getByRole("dialog", { name: "Seen by 1 agent" });
    await list.waitFor();
    assert.equal(await list.getByRole("button", { name: "Open " + reader }).count(), 1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, "project-chat-seen-" + viewport.width + ".png") });
    }
    await list.getByRole("button", { name: "Open " + reader }).click();
    await page.waitForFunction(address => location.hash.includes(encodeURIComponent(address)), reader);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, "no horizontal overflow at " + viewport.width);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
