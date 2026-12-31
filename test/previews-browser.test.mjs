// Dev server previews in the browser: the switch in Settings, the proposal's card, Open preview in the thread, and the closed line.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { broadcastTopic, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { productionDistDir } from "../lib/ui-build-output.ts";
import { fromChat, phoneFixture } from "../tools/smoke-ui.mjs";
import { sessionProcess } from "./helpers/preview-session.mjs";
import { scaled } from "./helpers/time.mjs";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));
const built = existsSync(join(WEB, productionDistDir(WEB), "BUILD_ID"));
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1" || (!built && "no production build of web/: run npm run build first"), timeout: 90_000 };
const wait = { timeout: scaled(15_000) };

test("the operator turns previews on, opens a proposed port from its thread and closes it", browserTest, async (t) => {
  const fixture = await phoneFixture({ previewAddress: () => "127.0.0.1" });
  t.after(() => fixture.close());
  const proc = await sessionProcess(t);
  const sessionId = "preview-browser";
  const label = sessionLabel(sessionId);
  await recordSession({ stateDir: fixture.stateDir, project: fixture.project, peer: "claude", session: label, peers: ["claude"] },
    { id: sessionId, cwd: process.cwd(), harness: "claude", event: "SessionStart", proc: { pid: proc.pid, start: processStart(proc.pid) } });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const view = `${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(`claude#${label}`)}`;
  const pages = [];
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 768 }, colorScheme, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(view);
    pages.push({ page, width, name: `${width}-${colorScheme}` });
  }
  const shoot = async (step) => {
    for (const { page, name, width } of pages) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${step} at ${width}px scrolls sideways`);
      if (process.env.TEMMO_SHOT_DIR) await page.screenshot({ path: join(process.env.TEMMO_SHOT_DIR, `preview-${step}-${name}.png`) });
    }
  };
  const [{ page: phone }] = pages;

  const chats = new Map();
  for (const { page, width } of pages) {
    chats.set(page, page.url());
    if (width === 360) await fromChat(page, "Settings");
    else await page.getByRole("button", { name: "Settings", exact: true }).filter({ visible: true }).click(wait);
    await page.locator('[data-settings-section="previews"]').click(wait);
    await page.getByRole("switch", { name: "Dev server previews" }).scrollIntoViewIfNeeded(wait);
  }
  const toggle = phone.getByRole("switch", { name: "Dev server previews" });
  assert.equal(await toggle.getAttribute("aria-checked"), "false", "previews start off");
  await toggle.focus();
  await phone.keyboard.press("Space");
  await phone.waitForFunction(() => document.querySelector("[role=switch][aria-labelledby=previews-title]")?.getAttribute("aria-checked") === "true", null, wait);
  assert.equal(JSON.parse(readFileSync(join(fixture.configHome, "temmo", "defaults.json"), "utf8")).previews, true);
  await shoot("settings");
  for (const { page } of pages) await page.goto(chats.get(page));

  const id = "0f1e2d3c4b5a";
  fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "approval", from: "claude", session: label, harness: "claude", id, tool: "open_preview",
    summary: "x", port: proc.port, reason: "The settings form with the new validation messages", expiresAt: Date.now() + 120_000 }));
  for (const { page } of pages) await page.getByRole("button", { name: "Open preview" }).first().waitFor(wait);
  for (const { page } of pages) await page.getByText("Close earlier preview tabs before opening one from another session.").waitFor(wait);
  await shoot("proposed");
  await phone.getByRole("button", { name: "Open preview" }).first().click();
  const link = phone.getByRole("link", { name: "Open preview" });
  await link.waitFor(wait);
  assert.ok((await link.boundingBox()).height >= 44, "the link is a 44 px target");
  for (const { page } of pages) await page.getByRole("link", { name: "Open preview" }).waitFor(wait);
  await shoot("open");

  const popup = phone.waitForEvent("popup");
  await link.click();
  const preview = await popup;
  await preview.waitForURL(url => url.origin !== new URL(fixture.url).origin && url.pathname === "/", wait);
  assert.match(await preview.locator("body").innerText(), new RegExp(`localhost:${proc.port}`));

  await phone.getByRole("button", { name: `Close preview of port ${proc.port}` }).click();
  for (const { page } of pages) await page.getByText(`Preview of port ${proc.port} closed · You closed it`).waitFor(wait);
  await shoot("closed");
  await preview.goto(`${fixture.url}/api/preview/${id}`);
  await preview.getByRole("heading", { name: "This preview closed" }).waitFor(wait);
  if (process.env.TEMMO_SHOT_DIR) await preview.screenshot({ path: join(process.env.TEMMO_SHOT_DIR, "preview-closed-page-360-light.png") });
});
