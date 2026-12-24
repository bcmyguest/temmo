// The new-thread composer lists a configured ACP agent (lib/acp-agents.ts): one default-model row, the question it
// raises where the sandbox is the default and it cannot run there, and a start that names a host place.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { acpAgentsFile } from "../lib/acp-agents.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const SIZES = [{ name: "phone", width: 360, height: 780 }, { name: "desktop", width: 1024, height: 800 }];

test("an agent is one default-model row, says it runs on this machine, and starts in a folder", browserTest, async (t) => {
  // A fake openshell and a shared sandbox make the sandbox an offered place, so the default place is one the agent cannot take.
  const bin = tempDir(t, "temmo-acp-picker-bin-");
  for (const name of ["openshell", "gemini"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\n");
    chmodSync(join(bin, name), 0o755);
  }
  const fixture = await phoneFixture({ peers: "claude", env: { PATH: bin + ":" + process.env.PATH, TEMMO_OPENSHELL_SANDBOX: "shared" }, models: async () => ({ claude: ["opus", "haiku"] }) });
  t.after(() => fixture.close());
  const home = dirname(fixture.stateDir);
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
  const config = join(env.XDG_CONFIG_HOME, "temmo");
  mkdirSync(config, { recursive: true });
  chmodSync(config, 0o700);
  writeFileSync(join(config, "defaults.json"), JSON.stringify({ startPlace: "openshell" }));
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [{ name: "gemini", label: "Gemini CLI", command: "gemini", args: ["--acp"] }] }), { mode: 0o600 });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  for (const size of SIZES) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
    const starts = [];
    await page.route("**/api/start", route => {
      starts.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ status: "started", detail: "started" }) });
    });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
    const pill = page.getByRole("button", { name: /^Model: / });
    await pill.waitFor();
    await pill.click();
    const row = page.getByRole("group", { name: "gemini" }).getByRole("option", { name: "Default model" });
    await row.waitFor();
    await page.waitForTimeout(500); // the popover's open animation scales the rows until it ends
    if (size.width < 640) { const box = await row.boundingBox(); assert.ok(box.height >= 44, `the row is a 44 px touch target on a phone, got ${box.height}`); }
    if (process.env.TEMMO_ACP_SHOT) await page.screenshot({ path: join(process.env.TEMMO_ACP_SHOT, `acp-picker-menu-${size.name}.png`) });
    // The keyboard picks the row: search, then Enter.
    await page.getByRole("combobox", { name: "Search models" }).fill("gemini");
    await page.keyboard.press("Enter");
    assert.equal(await pill.getAttribute("aria-label"), "Model: gemini");
    await page.getByRole("button", { name: "Run on this machine, no sandbox" }).click();
    const note = page.locator('[data-new-session-status="host-only"]');
    await note.waitFor();
    assert.match(await note.textContent(), /Runs on this machine, no sandbox: Gemini CLI cannot run in the OpenShell sandbox/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no sideways scroll");
    if (process.env.TEMMO_ACP_SHOT) await page.screenshot({ path: join(process.env.TEMMO_ACP_SHOT, `acp-picker-note-${size.name}.png`) });
    await page.getByRole("textbox", { name: "Prompt" }).fill("Tidy the docs");
    await page.getByRole("button", { name: "Start session" }).click();
    await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
    assert.equal(starts.length, 1);
    assert.equal(starts[0].harness, "gemini");
    assert.equal(starts[0].model, undefined);
    assert.equal(starts[0].noSandbox, true);
    assert.notEqual(starts[0].place, "openshell");
    assert.ok(["folder", "worktree"].includes(starts[0].place), `place ${starts[0].place}`);
    await page.close();
  }
});
