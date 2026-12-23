import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

// Set TEMMO_SCREENSHOTS to a directory to keep a screenshot of each state per width and theme.
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const VIEWS = [360, 1024].flatMap(width => ["light", "dark"].map(colorScheme => ({ width, colorScheme })));
const CUTS = "Send now cuts the running turn and starts the next one with this.";
const ADDS = "Send now adds this to the running turn.";
const WARNING = "Send now stops the current turn";
const NEXT_CALL = "Send now reaches the agent at its next tool call.";

// Registers a live session; status set makes it runner-owned.
function addSession(fixture, harness, name, status) {
  const label = sessionLabel(name);
  const id = harness + "#" + label;
  const dir = join(fixture.stateDir, fixture.project);
  mkdirSync(join(dir, "registry"), { recursive: true });
  writeFileSync(join(dir, "registry", id + ".json"), JSON.stringify({ id, sessionId: name, cwd: "/tmp", harness, seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid) }));
  if (status) {
    mkdirSync(join(dir, "owned"), { recursive: true });
    writeFileSync(join(dir, "owned", label + ".json"), JSON.stringify({ v: 1, label, address: id, harness, project: fixture.project, place: "folder", permissionMode: "supervised", status }));
  }
  return { id, label, harness };
}

test("a session's composer and menu say what its harness can do, and offer no more", {
  skip: process.env.TEMMO_BROWSER_TEST !== "1",
  timeout: 180_000,
}, async (t) => {
  const fixture = await phoneFixture({ peers: "claude,codex,cursor" });
  t.after(() => fixture.close());
  const cursor = addSession(fixture, "cursor", "caps-cursor", "running");
  const claude = addSession(fixture, "claude", "caps-claude", "running");
  const codex = addSession(fixture, "codex", "caps-codex", "");
  // An open approval keeps the terminal session's turn live.
  fixture.inject(fixture.broadcast[0], JSON.stringify({ v: 1, kind: "approval", from: "codex", session: codex.label, harness: "codex",
    id: "0a1b2c3d4e5f", tool: "Bash", summary: "npm test", expiresAt: Date.now() + 600_000 }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  for (const { width, colorScheme } of VIEWS) {
    const phone = width === 360;
    const context = await browser.newContext({ viewport: { width, height: 780 }, colorScheme, hasTouch: phone, isMobile: phone });
    // The page defaults to dark whatever the system prefers; next-themes reads this key.
    await context.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const page = await context.newPage();
    const shot = name => SHOTS && page.screenshot({ path: join(SHOTS, `${name}-${width}-${colorScheme}.png`) });
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, "no sideways scroll");
    const open = session => page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: session.harness, session: session.id }));
    const settled = menu => menu.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished)));

    for (const [session, text] of [[claude, ADDS], [cursor, CUTS], [codex, NEXT_CALL]]) {
      await open(session);
      const note = page.getByText(text, { exact: true });
      await note.waitFor();
      const form = page.locator("form:has(#composer)");
      const warning = form.getByText(WARNING, { exact: true });
      const { height } = await form.boundingBox();
      if (phone) {
        const send = form.getByRole("button", { name: "Send now", exact: true });
        assert.equal(await send.evaluate(node => document.getElementById(node.getAttribute("aria-describedby")).textContent), text, "the button says what it does");
        assert.ok((await note.boundingBox()).width <= 1, "no hint line on a phone");
        assert.equal(await warning.count(), 0, "an empty box has nothing to warn about");
        assert.ok(height <= 130, `the empty composer is ${height} px high`);
      } else assert.ok(await note.isVisible());
      await page.getByRole("textbox", { name: "Message", exact: true }).fill("Check the failing test first");
      if (phone) {
        if (session === cursor) {
          await warning.waitFor();
          assert.ok((await warning.boundingBox()).height < 24, "the warning is one line");
        } else assert.equal(await warning.count(), 0, "only a cut turn is worth a warning");
        assert.equal((await form.boundingBox()).height, height, "the composer does not jump");
      } else assert.equal(await warning.isVisible(), false);
      await fits();
      await shot("send-now-" + session.harness);
      await page.getByRole("textbox", { name: "Message", exact: true }).fill("");
    }

    // The terminal Codex session: /permission and /mode are listed as unavailable, with the reason on screen.
    await page.getByRole("button", { name: "Actions: slash commands for this session" }).click();
    const actions = page.getByRole("menu").filter({ hasText: "Commands for this session" });
    await actions.waitFor();
    await settled(actions);
    for (const name of ["mode", "permission"]) {
      const item = actions.getByRole("menuitem", { name: new RegExp("^/" + name + "\\b") });
      assert.equal(await item.getAttribute("aria-disabled"), "true");
      assert.match(await item.textContent(), /runs outside it/);
    }
    await actions.getByRole("menuitem", { name: /^\/permission/ }).scrollIntoViewIfNeeded();
    await fits();
    await shot("actions-terminal-codex");
    await page.keyboard.press("Escape");
    await actions.waitFor({ state: "detached" });
    const composer = page.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill("/perm");
    const row = page.getByRole("listbox", { name: "Session commands" }).getByRole("option");
    assert.equal(await row.getAttribute("aria-disabled"), "true");
    assert.match(await row.textContent(), /runs outside it/);
    await shot("slash-terminal-codex");
    await composer.fill("");

    for (const [session, blocked] of [[cursor, true], [claude, false]]) {
      await open(session);
      await page.getByRole("button", { name: "Session actions for " + session.id }).click();
      const compact = page.getByRole("menuitem", { name: /^Compact/ });
      await compact.waitFor();
      assert.equal(await compact.getAttribute("aria-disabled"), blocked ? "true" : null);
      if (blocked) assert.match(await compact.textContent(), /no compaction trigger/);
      await settled(page.getByRole("menu"));
      await fits();
      await shot("compact-" + session.harness);
      await page.keyboard.press("Escape");
    }
    await context.close();
  }
});
