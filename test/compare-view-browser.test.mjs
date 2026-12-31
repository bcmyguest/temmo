// The Compare and Code tabs of finished attempts, with changes read from real commits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const CLAUDE = {
  "src/search.ts": "const index = new Map();\n\nexport function search(text) {\n  return index.get(text) ?? [];\n}\n",
  "src/search-index.ts": "export const build = () => {};\n".repeat(40), "src/words.ts": "export const words = 1;\n", "src/load.ts": "export const load = 1;\n",
  "docs/search.md": "# Search\n", "test/search.test.ts": 'test("finds a note", () => {});\ntest("finds a misspelled note", () => {});\n',
};
const CODEX = { "src/search.ts": "export function search(db, text) {\n  return db.match(text);\n}\n", "db/search-table.sql": "create virtual table notes_search using fts5(body);\n" };

for (const [name, context] of SIZES) test("sizes and files of two attempts at " + name, browserTest, async (t) => {
  const world = await compareWorld(t, context);
  const { page } = world;
  await world.begin("Make search fast");
  world.work(1, CLAUDE);
  world.work(2, CODEX);
  world.finish(1);
  assert.equal(await page.getByRole("button", { name: "Compare", exact: true }).count(), 0, "Compare waits for the last agent");
  world.finish(2);
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const size = page.locator('[data-row="Size of the change"]');
  await size.getByText("6 files, 50 lines").waitFor();
  assert.match(await size.locator('[data-cell="1"]').innerText(), /2 new tests/);
  assert.match(await size.locator('[data-cell="2"]').innerText(), /^2 files, 4 lines\s+No new tests$/);
  assert.equal(await world.overflow(), false);
  await world.shot("compare-size-" + name);

  await page.getByRole("tab", { name: "Code" }).click();
  const shared = page.locator('[data-shared-file="src/search.ts"]');
  await shared.getByText("return db.match(text);").waitFor();
  assert.equal(await shared.locator("[data-version]").count(), 2);
  const alone = page.getByRole("region", { name: "Only Opus" });
  assert.equal(await alone.locator("[data-diff-file]").count(), 3);
  await alone.getByRole("button", { name: "Show 2 more" }).click();
  assert.equal(await alone.locator("[data-diff-file]").count(), 5);
  assert.equal(await page.getByRole("region", { name: "Only Codex default model" }).locator("[data-diff-file]").count(), 1);
  assert.equal(await world.overflow(), false);
  await world.shot("code-" + name);
  // One step back leaves the comparison, whichever tab was open.
  if (context.isMobile) await page.getByRole("button", { name: /^Back/ }).click(); else await page.getByRole("button", { name: "Back to the thread" }).click();
  await page.getByRole("region", { name: "Attempts" }).waitFor();
  assert.deepEqual(world.problems, []);
});

test("a failed attempt is left out and named, and three fit a 360 px phone", browserTest, async (t) => {
  const world = await compareWorld(t, { ...DARK_PHONE, viewport: { width: 360, height: 780 } });
  const { page } = world;
  await world.begin("Make search fast", 3);
  world.work(1, CLAUDE);
  world.work(2, CODEX);
  world.work(3, CODEX);
  for (const n of [1, 2, 3]) world.finish(n);
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.locator('[data-row="Size of the change"] [data-cell="3"]').getByText("2 files, 4 lines").waitFor();
  assert.equal(await page.locator("[data-column]").count(), 3);
  assert.equal(await world.overflow(), false);
  await world.shot("compare-three-360-dark");
  world.finish(3, "error", "The build ran out of memory");
  await page.reload();
  await page.getByText(/^2 finished; .+ did not, so these are the ones compared\.$/).waitFor();
  assert.equal(await page.locator("[data-column]").count(), 2);
});
