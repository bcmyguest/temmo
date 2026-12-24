// The saved-work notice of a failed or stalled sandboxed session, and Continue in a new session, at phone and desktop
// width, light and dark. Screenshots go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const NEXT = "claude#00000000000000aa";
const VIEWS = [["390", 390, 844, true], ["1440", 1440, 900, false]];

test("a failed or stalled sandboxed session shows its saved work and continues in a new session", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 }, async (t) => {
  const starts = [];
  let answer;
  const fixture = await phoneFixture({ runner: () => ({ queuedStarts: async () => ({ status: 200, body: { starts: [] } }), start: async (input) => { starts.push(input); return answer; } }) });
  t.after(() => fixture.close());
  const label = fixture.address.split("#")[1];
  const file = join(fixture.stateDir, fixture.project, "owned", label + ".json");
  const record = (extra) => writeState(file, {
    v: 1, label, address: fixture.address, harness: "claude", nativeId: label, model: "claude-opus-5-5", project: fixture.project, cwd: "/tmp", place: "openshell",
    permissionMode: "full-access", status: "idle", approvals: [], updatedAt: Date.now(), lastReport: { outcome: "error", text: "Connection closed" },
    saved: { ref: `refs/temmo/saved/${label}`, sha: "a".repeat(40), base: "b".repeat(40), commits: 2, files: 3, names: ["lib/limits.ts", "test/limits.test.mjs", "docs/limits.md"], at: Date.now() - 180_000 }, ...extra,
  });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const [name, width, height, phone] of VIEWS) for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: scheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
    const shot = async (what) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/continue-${what}-${name}-${scheme}.png`, animations: "disabled" }); };
    const open = () => page.goto(fixture.url + "/?" + Math.random() + "#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: fixture.address }));
    const notice = page.locator(`[data-saved-work="${fixture.address}"]`);
    const button = notice.getByRole("button", { name: "Continue in a new session", exact: true });

    record({ lastReport: { outcome: "success", text: "Done" } });
    await open();
    await page.getByRole("textbox").first().waitFor();
    assert.equal(await notice.count(), 0, "a session whose turn succeeded shows no notice");

    record({});
    await open();
    await notice.getByText("Saved on this computer: 2 commits and 3 uncommitted files (lib/limits.ts, test/limits.test.mjs, docs/limits.md), 3m ago.").waitFor();
    if (phone) assert.ok((await button.boundingBox()).height >= 44);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
    await shot("failed");

    answer = { status: 409, body: { error: "6 sandboxes are open, the limit; close one first" } };
    await button.click();
    await notice.getByText("Not continued: 6 sandboxes are open, the limit; close one first").waitFor();
    await shot("refused");

    answer = { status: 202, body: { status: "queued", detail: "claude is at its limit of 3; this start waits in the queue (place 1) and starts when a session ends" } };
    await button.click();
    await notice.getByText(/^Queued: claude is at its limit of 3/).waitFor();
    assert.ok(await button.isEnabled(), "a queued start that fails can be tried again");
    await shot("queued");

    record({ status: "running", run: { id: "r1", startedAt: Date.now() }, down: { reason: "no activity for 30 minutes", at: Date.now() }, saveFailed: { at: Date.now(), reason: "sandbox aic-cl-demo: sandbox not found" } });
    await open();
    await notice.getByText(/The last save failed \(sandbox aic-cl-demo: sandbox not found\), so later edits may be missing\./).waitFor();
    await shot("stalled");

    // The start is still running when the reader leaves the chat and comes back.
    starts.length = 0;
    let finish;
    answer = new Promise((resolve) => { finish = resolve; });
    await button.click();
    const chat = await page.evaluate(() => location.hash);
    await page.evaluate(() => { location.hash = "home"; });
    await notice.waitFor({ state: "detached" });
    await page.evaluate((hash) => { location.hash = hash; }, chat);
    await notice.getByText("Starting a new session. This can take a few minutes.").waitFor();
    assert.ok(await button.isDisabled(), "a running start cannot be started twice");
    await shot("starting");
    finish({ status: 201, body: { session: NEXT } });
    await page.waitForFunction(next => new URLSearchParams(location.hash.slice(1)).get("session") === next, NEXT);
    assert.deepEqual(starts.map(({ harness, model, place, continue: from }) => ({ harness, model, place, from })), [{ harness: "claude", model: "claude-opus-5-5", place: "openshell", from: fixture.address }]);
    await page.close();
  }
});
