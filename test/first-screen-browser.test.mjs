// The first minutes on a fresh machine: Home says what Temmo needs, and Open a repo works without GitHub's command.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { availableHarnesses } from "../lib/sessions/launch.ts";
import { freshMachine } from "./helpers/fresh-machine.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const VIEWS = [[390, 844, true], [1280, 800, false]];

async function pages(t, fixture, walk) {
  const env = process.env.CHROME_LIBRARY_PATH ? { ...process.env, LD_LIBRARY_PATH: process.env.CHROME_LIBRARY_PATH } : process.env;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, env, args: ["--no-zygote", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  for (const [width, height, phone] of VIEWS) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(fixture.url + "/#level=home");
    await walk(page, phone);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll");
    assert.deepEqual(errors, []);
    await context.close();
  }
}

test("with no project, Home names the next step, copies the installed agent's command, and opens a repo by its folder", browserTest, async t => {
  const fixture = await freshMachine(t, { commands: { codex: "exit 0" } });
  const repos = { true: "code/phone-app", false: "code/desk-app" };
  const roots = Object.values(repos).map(path => fixture.repo(path));
  // Agents installed outside the fixture's PATH count too (lib childEnv), so the expected command comes from the same lookup.
  const installed = availableHarnesses({ peers: [] }, fixture.env)[0];
  const command = installed === "cursor" ? "agent" : installed;
  let first = true;
  await pages(t, fixture, async (page, phone) => {
    // The second pass finds the project the first one opened, so only the first sees the empty Home.
    if (first) {
      const card = page.getByRole("region", { name: "No project yet" });
      await card.getByText(command, { exact: true }).waitFor();
      assert.equal(await page.getByText("No sessions in any project yet.").count(), 0);
      assert.equal(await page.getByText(/Pull requests/).count(), 0);
      await card.getByRole("button", { name: /copy/i }).click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command);
      await card.getByRole("button", { name: "Open a repo from here instead" }).click();
    } else await page.getByRole("button", { name: "Open a repo", exact: true }).filter({ visible: true }).click();
    first = false;
    const sheet = page.getByRole("dialog", { name: "Open a repo" });
    await sheet.getByText(/gh, is not installed on the computer that runs Temmo/).waitFor();
    assert.equal(await sheet.getByRole("link", { name: "Install gh" }).getAttribute("href"), "https://cli.github.com");
    assert.equal(await sheet.getByText("ENOENT").count(), 0);

    const folder = sheet.getByRole("textbox", { name: "Or type the folder of a git repo" });
    await folder.fill("~/code");
    await folder.press("Enter");
    await sheet.getByRole("button", { name: "Open the project" }).click();
    await sheet.getByRole("alert").getByText(/is not the top of a git repo/).waitFor();
    await sheet.getByRole("button", { name: "Back to the list" }).click();
    await folder.fill("~/" + repos[phone] + "/");
    await folder.press("Enter");
    const name = repos[phone].split("/")[1];
    await sheet.getByRole("heading", { name }).waitFor();
    await sheet.getByText(/Temmo calls this the factory/).waitFor();
    await sheet.getByRole("button", { name: "Open the project" }).click();
    await sheet.waitFor({ state: "detached" });
    await page.waitForFunction(name => decodeURIComponent(location.hash).includes("project=" + name), name);
  });
  for (const root of roots) assert.equal(existsSync(join(root, "MISSION.md")), false, "nothing typed, nothing written");
});

test("signed out of GitHub, Open a repo lists the local repos and gives the sign-in command", browserTest, async t => {
  const fixture = await freshMachine(t, { commands: { gh: "echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4" } });
  fixture.repo("notes");
  await pages(t, fixture, async page => {
    await page.getByRole("button", { name: "Open a repo from here instead" }).click();
    const sheet = page.getByRole("dialog", { name: "Open a repo" });
    await sheet.getByRole("button", { name: /^Open notes,/ }).waitFor();
    await sheet.getByText(/is not signed in/).waitFor();
    await sheet.getByText("gh auth login", { exact: true }).waitFor();
  });
});
