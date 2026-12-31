// Follow-ups in a comparison, end to end: what the server keeps of a post, how the Compare screen sends one and says who got
// it, and the review that runs again on the new work.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readComparison } from "../lib/comparison.ts";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const heldBy = (world) => (readComparison(world.cfg(), world.fixture.threads[0].id).followUps ?? []).map(({ text, to }) => [text, to.map((item) => item.n)]);

/** Two finished attempts with their work saved, and the Compare screen open on them. */
async function opened(t, context, options) {
  const world = await compareWorld(t, context, options);
  await world.begin("Make search fast");
  for (const n of [1, 2]) { world.work(n, { [`src/${n}.ts`]: "one\n" }); world.finish(n); }
  await world.page.getByRole("button", { name: "Compare", exact: true }).click();
  await world.page.getByRole("button", { name: "Keep Codex default model" }).waitFor();
  return world;
}

const follow = (page) => page.getByRole("button", { name: "Send a follow-up" });
/** Sends text from the Compare screen, to all or to the named attempt. */
async function send(page, text, to = "All") {
  await follow(page).click();
  await page.getByRole("radio", { name: to }).check({ force: true });
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("button", { name: /^Send · To / }).click();
}

test("a post from the thread and a message in an attempt's own chat are both kept", browserTest, async (t) => {
  const world = await compareWorld(t, DARK_PHONE);
  const { page, fixture } = world;
  await world.begin("Make search fast");
  const post = (body) => page.evaluate((input) => fetch("/api/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }).then((r) => r.status), { project: fixture.project, ...body });
  const thread = fixture.threads[0].id;
  assert.equal(await post({ target: "all", thread, channel: true, body: "Keep it small" }), 201);
  assert.equal(await post({ target: "codex#" + "2".repeat(16), thread, literal: true, body: "Add a test" }), 201);
  assert.equal(await post({ target: "claude#" + "1".repeat(16), body: "Use an index" }), 201);
  await until(() => heldBy(world).length === 3);
  assert.deepEqual(heldBy(world), [["Keep it small", [1, 2]], ["Add a test", [2]], ["Use an index", [1]]]);
});

for (const [name, context] of SIZES) test("a follow-up from the Compare screen says that Compare returns at " + name, browserTest, async (t) => {
  const world = await opened(t, context);
  const { page, own } = world;
  await follow(page).scrollIntoViewIfNeeded();
  assert.ok((await follow(page).boundingBox()).height >= 44);
  await world.shot("compare-" + name);
  await follow(page).click();
  await page.waitForFunction(() => document.activeElement?.id === "composer");
  assert.equal(await page.getByRole("button", { name: "Keep Codex default model" }).count(), 0, "one thing to do at a time");
  assert.equal(await world.overflow(), false);
  await world.shot("asking-" + name);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Send a follow-up");

  await send(page, "Also find misspelled words", "Codex default model");
  await page.getByText("Follow-up sent to Codex default model only. Compare returns when the agents stop.").waitFor();
  assert.deepEqual(heldBy(world), [["Also find misspelled words", [2]]]);
  assert.equal(await page.locator("#composer").count(), 0);
  await world.shot("sent-" + name);
  own(2, { status: "running" });
  await page.getByText("1 of 2 agents finished. Compare returns when all have stopped.").waitFor();
  await world.shot("working-" + name);
  assert.equal(await page.getByRole("button", { name: /^Keep / }).count(), 0);
  await send(page, "Keep it small");
  await until(() => heldBy(world).length === 2);
  assert.deepEqual(heldBy(world)[1], ["Keep it small", [1, 2]]);
  world.finish(2);
  await page.getByRole("button", { name: "Keep Codex default model" }).waitFor();
  assert.equal(await page.locator("[data-uneven]").innerText(), "Only Codex default model got the follow-up “Also find misspelled words”.");
  assert.equal(await world.overflow(), false);
  await world.shot("uneven-" + name);
  assert.deepEqual(world.problems, []);
});

test("a follow-up shows at once, and one that fails leaves its text and says why", browserTest, async (t) => {
  const { page, shot } = await opened(t, DARK_PHONE);
  let answer;
  await page.route("**/api/send", async (route) => { await new Promise((next) => { answer = next; }); await route.fulfill({ status: 503, json: { error: "The bus is away" } }); });
  await send(page, "Use fewer files");
  await page.getByText("Sending the follow-up to all agents…").waitFor();
  answer();
  await page.getByText(/The bus is away/).first().waitFor();
  assert.equal(await page.getByText("Sending the follow-up").count(), 0);
  await page.waitForFunction(() => document.getElementById("composer").value === "Use fewer files");
  await shot("failed-390-dark");
});

test("the review runs again by itself on the work a follow-up changed, and not when nothing changed", browserTest, async (t) => {
  const world = await opened(t, DARK_PHONE);
  const { page, starts, own } = world;
  const reviews = () => starts.filter((start) => start.attempt.n === 0).length;
  const review = (label, pick) => world.review({ rows: [[label, "one", "two"]], pick, why: "Smaller.", instead: "Choose {1} for speed." });
  const suggestion = page.getByRole("region", { name: "Suggestion" });
  await review("First", 2);
  await suggestion.getByRole("heading", { name: "Codex default model" }).waitFor({ timeout: 20_000 });

  await send(page, "Also find misspelled words");
  await until(() => heldBy(world).length === 1);
  own(1, { status: "running" });
  await page.getByText("1 of 2 agents finished. Compare returns when all have stopped.").waitFor();
  world.work(1, { "src/1.ts": "one\ntwo\n" });
  world.finish(1);
  await suggestion.getByRole("heading", { name: "A reviewer is comparing the results again" }).waitFor({ timeout: 20_000 });
  await world.shot("again-390-dark");
  await until(() => reviews() === 2);
  await review("Second", 1);
  await suggestion.getByRole("heading", { name: "Opus" }).waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('[data-row="difference First"]').count(), 0);

  await send(page, "Is that all?");
  await until(() => heldBy(world).length === 2);
  own(2, { status: "running" });
  await page.getByText("1 of 2 agents finished. Compare returns when all have stopped.").waitFor();
  world.finish(2);
  await suggestion.getByRole("heading", { name: "Opus" }).waitFor({ timeout: 20_000 });
  await page.reload();
  await suggestion.getByRole("heading", { name: "Opus" }).waitFor();
  assert.equal(reviews(), 2);
  assert.deepEqual(world.problems, []);
});
