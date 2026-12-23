// Notes on the Diff tab's lines (web/app/diff-notes.tsx): written by line pick or by button, kept over a reload, marked
// when their lines change, and sent as one message. TEMMO_SHOT_DIR=<dir> also writes each state at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { diffWorktree } from "../tools/diff-fixture.mjs";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const RAIL = ".rail {\n  display: grid;\n}\n";

test("notes on diff lines survive a reload and a changed diff, and go to the agent as one message", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true });
  t.after(() => fixture.close());
  const thread = fixture.threads.find(item => item.id === "th_00000000000000a1");
  const write = diffWorktree(thread);
  const [lead] = thread.sessions;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const url = `${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(lead)}&tab=diff`;
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const phone = width === 360;
    write("rail.css", RAIL);
    const context = await browser.newContext({ viewport: { width, height: phone ? 800 : 768 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const posts = [];
    let release, held = new Promise(done => { release = done; });
    let answer = { status: 500, json: { error: "refused" } };
    await page.route("**/api/send", route => { posts.push(route.request().postDataJSON()); return held.then(() => route.fulfill(answer)); });
    await page.goto(url);
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    const tray = page.getByRole("region", { name: "Notes" });
    const form = page.getByRole("form", { name: "Note" });
    const rail = page.locator('[data-diff-file="rail.css"]');

    // The server may still hold the last pass's diff.
    await page.getByRole("button", { name: "Refresh" }).click();
    await rail.getByText("+3").waitFor();

    // By line number: a tap picks one line, and the form can widen it to a range.
    await rail.locator('[data-column-number="1"]').first().click();
    await form.waitFor();
    assert.equal(await form.getByLabel("First line").inputValue(), "1");
    await form.getByLabel("Last line").fill("9");
    await form.getByText("This diff does not show all of these lines.").waitFor();
    await form.getByLabel("Last line").fill("2");
    assert.equal(await form.getByLabel("Picked lines").innerText(), ".rail {\n  display: grid;");
    await form.getByLabel("Your note", { exact: true }).fill("Use flex here.");
    if (phone) for (const control of [form.getByLabel("First line"), form.getByLabel("Version of the file"), form.getByRole("button", { name: "Save note" })]) assert.ok((await control.boundingBox()).height >= 44, "a 44 px target");
    await shot("note-form");
    await form.getByRole("button", { name: "Save note" }).click();
    await rail.locator("[data-diff-note]").getByText("Use flex here.").waitFor();

    // By keyboard alone, on the other file.
    const add = page.getByRole("button", { name: "Add a note on sidebar.css" });
    await add.focus();
    await page.keyboard.press("Enter");
    await form.waitFor();
    await page.keyboard.type("Why this width?");
    await page.keyboard.press("Control+Enter");
    await tray.getByText("2 notes", { exact: true }).waitFor();
    assert.ok(await add.evaluate(node => node === document.activeElement), "focus returns to the file");
    await shot("note-saved");

    await page.reload();
    await tray.getByText("2 notes", { exact: true }).waitFor();
    write("rail.css", "/* Rail */\n" + RAIL);
    await page.getByRole("button", { name: "Refresh" }).click();
    await tray.getByText("2 notes, some on lines that changed").click();
    await tray.getByText("These lines moved or changed after you wrote this.").waitFor();
    assert.equal(await tray.getByText("rail.css:1-2", { exact: true }).count(), 1, "the anchor stays as written");
    assert.equal(await rail.locator("[data-diff-note]").count(), 0, "a moved note sits on no line");
    await shot("note-moved");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll");

    await tray.getByText(/stay in this browser/).waitFor();
    const sendButton = tray.getByRole("button", { name: /^Send 2 notes to / });
    await sendButton.click();
    await tray.getByText("Sending…").waitFor();
    for (const name of [/^Edit the note/, /^Remove the note/]) assert.ok(await tray.getByRole("button", { name }).first().isDisabled(), "a note being sent cannot change");
    release();
    await tray.getByText(/may have arrived/).waitFor();
    assert.ok(await tray.getByRole("button", { name: /^Edit the note/ }).first().isEnabled());
    await shot("note-send-failed");
    answer = { status: 200, json: { sent: false, draftHeld: true } };
    await sendButton.click();
    await tray.getByText("The agent’s terminal has an unsent draft.").waitFor();
    answer = { status: 201, json: { sent: true } };
    await tray.getByRole("button", { name: /anyway$/ }).click();
    await page.getByText(/^Notes sent to /).waitFor();
    assert.equal(await tray.count(), 0);
    const { target, body, literal, sendAnyway } = posts.at(-1);
    assert.deepEqual({ target, literal, sendAnyway, calls: posts.length }, { target: lead, literal: true, sendAnyway: true, calls: 3 });
    assert.match(body, /rail\.css:1-2 \(.*changed.*\)\n> \.rail \{\n> {3}display: grid;\n\nUse flex here\./);
    assert.match(body, /sidebar\.css:\d+[^\n]*\n> [^\n]+\n\nWhy this width\?/);
    await page.reload();
    await rail.waitFor();
    assert.equal(await tray.count(), 0, "sent notes stay gone");
    await context.close();
  }
});
