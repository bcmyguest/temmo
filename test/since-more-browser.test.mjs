// The Since card at phone width: "N more" lists the folded rows in place, says what the cut left out, and keeps Mark seen.
// The page reads its real stream; each state snapshot carries a prepared `since` card (50 rows sent, 10 cut).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const SHOTS = process.env.TEMMO_SCREENSHOTS;
const SENT = 50, CUT = 10;

// Adds the prepared card to every state snapshot of the page's own stream, and leaves the rest of the stream alone.
function addSince(card) {
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if (new URL(typeof input === "string" ? input : input.url || String(input), location.href).pathname !== "/api/events") return response;
    let rest = "";
    const lines = new TransformStream({ transform(chunk, controller) {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop();
      for (const line of parts) {
        const frame = line.startsWith("data: ") && line.includes('"STATE_SNAPSHOT"') ? JSON.parse(line.slice(6)) : null;
        if (frame) frame.snapshot.since = card;
        controller.enqueue((frame ? "data: " + JSON.stringify(frame) : line) + "\n");
      }
    } });
    return new Response(response.body.pipeThrough(new TextDecoderStream()).pipeThrough(lines).pipeThrough(new TextEncoderStream()), { status: response.status, headers: response.headers });
  };
}

function since(now) {
  const row = index => ({ kind: "failed", title: "Stalled run " + index, project: "demo", at: now - 60_000 - index * 1000, session: "claude#" + String(index).padStart(16, "0") });
  const rows = Array.from({ length: SENT + CUT }, (_, index) => row(index));
  return { at: now - 3600_000, rows: rows.slice(0, 6), more: SENT + CUT - 6, folded: rows.slice(6, SENT), cut: CUT, cutKinds: { pr: 0, failed: CUT, merged: 0 } };
}

test("N more lists the folded rows in place at 390 px, and Recent progress has no card", browserTest, async (t) => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  // The app reads /api/events with fetch: the first frame is served and the stream stays open until the page aborts it.
  await page.addInitScript(addSince, since(Date.now()));
  await page.goto(fixture.url + "/#home");
  const main = page.getByRole("main");
  const toggle = main.getByRole("button", { name: "54 more", exact: true });
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.ok((await toggle.boundingBox()).height >= 44, "the toggle is a 44 px target");
  assert.equal(await main.locator("li", { hasText: "Stalled run" }).count(), 6, "the card starts with six rows");
  if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, "since-more-collapsed-390.png") }); }

  await toggle.click();
  const fewer = main.getByRole("button", { name: "Show fewer", exact: true });
  await fewer.waitFor();
  assert.equal(await fewer.getAttribute("aria-expanded"), "true");
  assert.equal(await main.locator("li", { hasText: "Stalled run" }).count(), SENT, "six rows and the 44 folded ones");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Show fewer", "focus stays on the toggle");
  assert.match(await main.getByText("10 oldest not listed").textContent(), /10 oldest not listed/);
  assert.equal(await main.getByText("10 failed sessions", { exact: true }).count(), 1);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "since-more-expanded-390.png") });

  await fewer.click();
  assert.equal(await main.locator("li", { hasText: "Stalled run" }).count(), 6, "Show fewer folds the rows again");
  const marked = page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === "/api/home-seen");
  await main.getByRole("button", { name: "Mark seen", exact: true }).click();
  await marked;
  // The card clears on the next server frame, which this harness does not send; the POST is the check here.

  await page.goto(fixture.url + "/#level=progress");
  await page.getByRole("region", { name: "Recent progress" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^\d+ more$/ }).count(), 0, "Recent progress has no N more control");
});
