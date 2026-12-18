import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

test("Open PRs for green reviews names each review in run order; Cancel opens none and the confirm opens them once", browserTest, async (t) => {
  const fixture = await phoneFixture({ landing: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const posts = [];
  page.on("request", request => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  const landPosts = () => posts.filter(path => path === "/api/land-reviews");

  await page.goto(fixture.url + "/");
  const button = page.getByRole("button", { name: "Open PRs for green reviews" });
  await button.waitFor({ timeout: scaled(10000) });

  await button.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("Open 2 PRs for green reviews?").waitFor({ timeout: scaled(5000) });
  assert.deepEqual(await dialog.getByRole("listitem").allInnerTexts(),
    ["decision-first/pm-merge-gate · Merge gate", "decision-first/ordinary · Fix the header"], "the PM merge gate opens first; the unanswered review is not listed");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden", timeout: scaled(5000) });
  assert.deepEqual(landPosts(), [], "Cancel sends nothing");
  assert.deepEqual(fixture.landed, [], "Cancel opens no PR");

  await button.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Open 2 PRs" }).click();
  await page.getByText("decision-first/ordinary · PR opened").waitFor({ timeout: scaled(10000) });
  assert.deepEqual(landPosts(), ["/api/land-reviews"], "the confirm sends one land request");
  assert.deepEqual(fixture.landed, ["builder/pm-merge-gate", "builder/ordinary"], "the run opens what the confirm listed, in that order");
});
