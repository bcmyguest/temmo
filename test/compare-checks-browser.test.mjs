// The project's checks on the Compare tab: set up in place, run on each attempt's commit in a sandbox, and shown as they ended.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const GOOD = { "src/search.txt": "fast\n" };
const BAD = { "src/search.txt": "slow\n", "test/search.test.ts": 'test("finds", () => {});\n' };
const FAST = "grep fast src/search.txt";

for (const [name, context] of SIZES) test("checks are set up and shown at " + name, browserTest, async (t) => {
  const world = await compareWorld(t, context, { boxes: true });
  const { page } = world;
  await world.begin("Make search fast");
  world.work(1, GOOD);
  world.work(2, BAD);
  world.finish(1);
  world.finish(2);
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const form = page.getByRole("form", { name: "Checks" });
  await form.getByRole("heading", { name: "No checks set up" }).waitFor();
  assert.equal(await world.overflow(), false);
  await world.shot("checks-none-" + name);
  await form.getByRole("textbox").fill(`test -f src/search.txt\n${FAST}`);
  await form.getByRole("button", { name: "Save and run" }).click();
  const row = page.locator('[data-row="checks"]');
  await row.locator('[data-cell="1"]').getByText("All passed").waitFor({ timeout: 40_000 });
  await row.locator('[data-cell="2"]').getByText("1 failed").waitFor({ timeout: 40_000 });
  assert.match(await row.innerText(), /The same 2 checks, in a new sandbox each/);
  assert.match(await row.locator('[data-cell="2"]').innerText(), /1 passed[\s\S]*It changed 1 test file/);
  await row.getByRole("button", { name: "Show each check" }).click();
  await page.locator(`[data-row="check ${FAST}"] [data-cell="2"]`).getByRole("button", { name: "Output" }).click();
  await page.getByLabel(`Output of ${FAST}, Codex default model`).getByText("Exit code 1").waitFor();
  assert.equal(await world.overflow(), false);
  await world.shot("checks-done-" + name);

  await page.getByRole("button", { name: "Change the checks" }).click();
  await form.getByRole("textbox").fill("true");
  await form.getByRole("button", { name: "Save and run" }).click();
  await page.locator('[data-row="checks"] [data-cell="2"]').getByText("All passed").waitFor({ timeout: 40_000 });
  assert.match(await row.innerText(), /The same check, in a new sandbox each/);
  assert.deepEqual(world.problems, []);
});

test("a card says its checks run only while they do", browserTest, async (t) => {
  const world = await compareWorld(t, DARK_PHONE, { boxes: true });
  const { page } = world;
  await world.begin("Make search fast");
  for (const n of [1, 2]) { world.work(n, GOOD); world.finish(n); }
  const card = page.locator('[data-attempt="1"]');
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("form", { name: "Checks" }).getByRole("textbox").fill("sleep 8");
  await page.getByRole("button", { name: "Save and run" }).click();
  await page.locator('[data-row="checks"]').getByText("Running 1 of 1").waitFor();
  await page.getByRole("button", { name: /^Back/ }).click();
  await card.getByText("running the project's checks").waitFor();
  await world.shot("checking-390-dark");
  await card.getByText("running the project's checks").waitFor({ state: "detached", timeout: 40_000 });
  assert.deepEqual(world.problems, []);
});
