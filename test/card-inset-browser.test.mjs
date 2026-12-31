// A waiting card, the line above it and the messages around it keep the same side padding, on a phone's overlay scrollbar and on a desktop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const PADDING = 11;

test("waiting cards stay inside the chat's side padding", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async t => {
  const fixture = await phoneFixture({ attention: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const at = "/#project=" + fixture.project;
  for (const width of [360, 390, 1280]) {
    const phone = width < 768;
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone });
    for (const [name, hash] of [["thread", "&level=thread&thread=" + fixture.threads[0].id], ["session", "&level=session&session=" + encodeURIComponent(fixture.address)]]) {
      await page.goto(fixture.url + at + hash);
      const cards = page.locator("[data-message-id] :is([data-surface], [data-card])");
      await cards.first().waitFor({ timeout: scaled(15_000) });
      const boxes = await page.evaluate(() => {
        const side = node => { const box = node.getBoundingClientRect(); return [box.left, box.right]; };
        const list = document.querySelector("[data-message-id]").parentElement;
        const style = getComputedStyle(list), [left, right] = side(list);
        return {
          inner: [left + parseFloat(style.paddingLeft), right - parseFloat(style.paddingRight)],
          cards: [...document.querySelectorAll("[data-message-id] :is([data-surface], [data-card])")].map(card => ({ card: side(card), line: side(card.parentElement.firstElementChild) })),
        };
      });
      const where = `${name} at ${width}px: ${JSON.stringify(boxes)}`;
      assert.ok(boxes.cards.length > 0, where);
      for (const { card, line } of boxes.cards) {
        assert.ok(Math.abs(card[0] - boxes.inner[0]) <= 1 && Math.abs(card[1] - boxes.inner[1]) <= 1, "the card spans the messages' padding, " + where);
        assert.ok(card[0] >= PADDING && card[1] <= width - PADDING, "the card is on screen, " + where);
        assert.ok(line[0] >= boxes.inner[0] - 1 && line[1] <= boxes.inner[1] + 1, "the line above is inside it, " + where);
      }
    }
    await page.close();
  }
});
