// The reviewer on the Compare tab: it starts when the operator opens Compare, and its answer shows only when it is a valid one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const REVIEW = {
  rows: [["How it works", "Builds its own index in memory", "Asks the database to search"], ["After a restart", "Builds the index again", "Nothing to rebuild"], ["Misspelled words", "Finds them", "Does not find them"]],
  pick: 2, why: "Smaller, and nothing to rebuild after a restart.", instead: "Choose {1} if finding misspelled words matters more.",
};

async function finishedWorld(t, context, options) {
  const world = await compareWorld(t, context, options);
  await world.begin("Make search fast");
  world.work(1, { "src/a.ts": "one\n" });
  world.work(2, { "src/b.ts": "two\n" });
  world.finish(1);
  world.finish(2);
  await world.page.getByRole("button", { name: "Compare", exact: true }).waitFor();
  return world;
}

for (const [name, context] of SIZES) test("a suggestion and the differences at " + name, browserTest, async (t) => {
  const world = await finishedWorld(t, context);
  const { page, starts } = world;
  assert.equal(starts.length, 2, "no reviewer before Compare is opened");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const card = page.getByRole("region", { name: "Suggestion" });
  await card.getByRole("heading", { name: "A reviewer is comparing the results" }).waitFor();
  await world.shot("review-wait-" + name);
  await world.review(REVIEW);
  await card.getByRole("heading", { name: "Codex default model" }).waitFor({ timeout: 20_000 });
  assert.match(await card.innerText(), /Suggested by a reviewer who did not see the names[\s\S]*Choose Opus if finding misspelled words matters more\./);
  const row = page.locator('[data-row="difference After a restart"]');
  assert.equal(await row.locator('[data-cell="1"]').innerText(), "Builds the index again");
  assert.equal(await row.locator('[data-cell="2"]').innerText(), "Nothing to rebuild");
  assert.deepEqual(await page.locator("[data-row]").evaluateAll(rows => rows.map(item => item.dataset.row)), ["difference How it works", "difference After a restart", "difference Misspelled words", "Size of the change"]);
  assert.equal(await world.overflow(), false);
  await world.shot("review-done-" + name);
  await page.reload();
  await card.getByRole("heading", { name: "Codex default model" }).waitFor();
  assert.equal(starts.length, 3, "opening it again starts no second reviewer");
  assert.deepEqual(world.problems, []);
});

test("no clear winner is said, and markup in an answer stays text", browserTest, async (t) => {
  const world = await finishedWorld(t, DARK_PHONE);
  const { page } = world;
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await world.review({ rows: [["Look", "<b>bold</b>", "[x](javascript:alert(1))"]], pick: 0, why: "Both do the job.", instead: "Choose {2} for less code." });
  await page.getByRole("heading", { name: "No clear winner" }).waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('[data-row="difference Look"] [data-cell="1"]').innerText(), "<b>bold</b>");
  assert.equal(await page.locator('[data-row="difference Look"] a').count(), 0);
});

test("an unusable answer and a refused start both say No suggestion, and can be asked again", browserTest, async (t) => {
  let full = true;
  const world = await finishedWorld(t, DARK_PHONE, { answer: input => (input.attempt.n === 0 && full ? { status: 409, body: { error: "6 sandboxes run already" } } : null) });
  const { page } = world;
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("heading", { name: "No suggestion" }).waitFor({ timeout: 20_000 });
  await page.getByText("6 sandboxes run already").waitFor();
  await world.shot("review-none-390-dark");
  full = false;
  await page.getByRole("button", { name: "Ask the reviewer again" }).click();
  await page.getByRole("heading", { name: "A reviewer is comparing the results" }).waitFor();
  await page.locator('[data-review="running"]').waitFor({ timeout: 20_000 });
  world.finish(0, "success", "I would keep the second one.");
  await page.getByText("The reviewer's answer could not be used: it is not JSON").waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('[data-row^="difference"]').count(), 0);
  assert.deepEqual(world.problems, []);
});
