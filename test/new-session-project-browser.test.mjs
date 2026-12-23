// The new-chat composer's project picker: switching project keeps the prompt typed so far, so starting a chat
// somewhere else needs no trip to the sidebar (web/app/new-session.jsx ProjectPill, web/app/chat-console.jsx switchProject).
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

// A fake claude on PATH, so the project counts as able to start a session and the composer opens. Its output is the
// session line the CLI prints first, which a start reads.
const FAKE_CLAUDE = `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("2.1.330 (Claude Code)"); process.exit(0); }
console.log("Started background session 66666666-2222-4333-8444-555555555555");
`;

async function open(t) {
  const bin = tempDir(t, "temmo-project-pill-bin-");
  mkdirSync(bin, { recursive: true });
  for (const name of ["claude", "cursor-agent"]) {
    writeFileSync(join(bin, name), FAKE_CLAUDE);
    chmodSync(join(bin, name), 0o755);
  }
  const fixture = await phoneFixture({ peers: "claude", env: { PATH: bin + ":" + process.env.PATH } });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  return { fixture, page };
}

// The composer opens from the header's New thread button on a phone.
async function composer(page, fixture) {
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.getByRole("button", { name: "New thread in " + fixture.project }).first().click();
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.waitFor({ timeout: scaled(15_000) });
  return prompt;
}

test("the composer names the project it starts in and lists every project", browserTest, async (t) => {
  const { fixture, page } = await open(t);
  await composer(page, fixture);
  const pill = page.getByRole("button", { name: "Project: " + fixture.project });
  await pill.waitFor();
  await pill.click();
  const list = page.getByRole("listbox", { name: "Project" });
  await list.waitFor();
  // The fixture serves two projects; both are offered, and the current one is marked.
  assert.equal(await list.getByRole("option").count(), 2);
  await list.getByRole("option", { selected: true, name: fixture.project + ", 1 waiting on you", exact: true }).waitFor();
});

test("picking another project keeps the typed prompt and moves the start there", browserTest, async (t) => {
  const { fixture, page } = await open(t);
  const prompt = await composer(page, fixture);
  await prompt.fill("Audit the release notes");
  await page.getByRole("button", { name: "Project: " + fixture.project }).click();
  await page.getByRole("listbox", { name: "Project" }).getByRole("option", { name: /decision-second/ }).click();
  // The composer reopens on the other project, with the same text and the header naming it.
  await page.getByRole("button", { name: "Project: decision-second" }).waitFor({ timeout: scaled(15_000) });
  assert.equal(await page.getByRole("textbox", { name: "Prompt" }).inputValue(), "Audit the release notes");
  await page.getByText("Project · decision-second", { exact: true }).waitFor();
  // Escape closes the composer and returns to the project chat it opened from.
  await page.keyboard.press("Escape");
  await page.getByText("Project · decision-first", { exact: true }).waitFor({ timeout: scaled(15_000) });
});
