// A page whose connection lost a frame reconnects by itself and shows the current rows, with no reload.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };

// Drops the first changed-rows frame that names "Lost" from the stream, as a broken proxy would.
function loseOneFrame() {
  window.lostFrames = window.fullLists = 0;
  const load = window.fetch;
  window.fetch = async (url, options) => {
    const response = await load(url, options);
    if (!String(url).includes("/api/events")) return response;
    let text = "";
    const body = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream({
      transform(chunk, controller) {
        text += chunk;
        for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
          const frame = text.slice(0, end + 2);
          if (!window.lostFrames && frame.includes("temmo.state-changes") && frame.includes("Lost name")) { window.lostFrames++; continue; }
          controller.enqueue(frame);
          if (frame.includes("STATE_SNAPSHOT")) window.fullLists++;
        }
      },
    })).pipeThrough(new TextEncoderStream());
    return new Response(body, { status: response.status, headers: response.headers });
  };
}

test("a renamed session reaches the page after its frame was lost", browserTest, async t => {
  const fixture = await phoneFixture({ peers: "claude", threads: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const streams = [], errors = [];
  page.on("request", request => { if (request.url().includes("/api/events")) streams.push(request.url()); });
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(loseOneFrame);
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session`);
  const registry = join(fixture.stateDir, fixture.project, "registry");
  const file = join(registry, fixture.address + ".json");
  // The full list, not its first page of active sessions, so the rename comes as a changed row.
  await page.waitForFunction(() => window.fullLists > 0);
  const opened = streams.length;
  writeState(file, { ...JSON.parse(readFileSync(file, "utf8")), name: "Lost name" });
  await page.waitForFunction(() => window.lostFrames === 1);
  assert.equal(await page.getByText("Lost name").count(), 0, "the page missed the change");
  writeState(join(registry, "claude#aaaaaaaaaaaa.json"), { id: "claude#aaaaaaaaaaaa", sessionId: "later", name: "Later session", cwd: "/tmp", harness: "claude", seenAt: Date.now() });
  await page.locator("main").getByText("Lost name").first().waitFor({ timeout: 20_000 });
  assert.equal(streams.length, opened + 1, "one reconnect");
  assert.deepEqual(errors, []);
});
