// The thread of a comparison: the task above the cards, no step marked that nobody does, and posts that reach the attempts alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const [ONE, TWO] = ["1".repeat(16), "2".repeat(16)];
const TASK = "Make search fast. Typing in the box must show matches within 100 ms on a folder of 5,000 notes, also right after a restart, and a misspelled word should still find its note. Keep the old address working, do not add a service, and write down in the README what changed for people who run this at home. Leave the sort order as it is.";

/** Two attempts at work, on their thread's page. */
async function started(t, context) {
  const world = await compareWorld(t, context);
  const { page } = world;
  await world.compose();
  await page.getByRole("textbox", { name: "Prompt" }).fill(TASK);
  await page.getByRole("button", { name: "Add another agent" }).click();
  await page.getByRole("button", { name: "Start 2 agents" }).click();
  const cards = page.getByRole("region", { name: "Attempts" });
  await cards.locator('[data-attempt="2"][data-phase="working"]').waitFor();
  return { ...world, cards };
}

for (const [name, context] of SIZES) test("the task stands above the cards and only work marks a step at " + name, browserTest, async (t) => {
  const { page, cards, finish, own, overflow, shot, problems } = await started(t, context);
  const task = cards.locator("[data-task-text]");
  if (context.isMobile) {
    const toggle = task.getByRole("button");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    const cut = (await task.boundingBox()).height;
    await task.click({ position: { x: 40, y: 10 } });
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    assert.ok((await task.boundingBox()).height > cut);
  } else assert.equal(await task.getByText("Show the whole task").count(), 0, "a task that fits offers nothing to open");
  assert.match(await task.innerText(), /Leave the sort order as it is\./);
  assert.equal(await page.getByText("No messages yet.").count(), 0);
  const first = cards.locator('[data-attempt="1"]');
  assert.equal(await first.locator('[aria-current="step"]').innerText(), "Build");
  assert.equal(await first.locator("article").getByRole("button", { name: "Open the chat with Opus" }).count(), 1, "the chat button belongs to its card");
  finish(1);
  await cards.locator('[data-attempt="1"][data-phase="finished"]').waitFor();
  assert.equal(await first.locator('[aria-current="step"]').count(), 0);
  assert.match(await first.getByRole("list", { name: "Steps" }).innerText(), /^Build\s*, done\s+Check\s+Review\s+Land$/);
  own(2, { status: "starting" });
  await cards.locator('[data-attempt="2"][data-phase="starting"]').waitFor();
  assert.equal(await cards.locator('[data-attempt="2"] [aria-current="step"]').count(), 0);
  assert.equal(await overflow(), false);
  await shot("thread-" + name);
  assert.deepEqual(problems, []);
});

test("a post reaches every attempt or the picked one, and no tag brings in anybody else", browserTest, async (t) => {
  const { page, shot, fixture, cards, own } = await started(t, DARK_PHONE);
  const line = page.locator("#composer-destination");
  // The sessions a post was copied to; the copy on the thread's own topic names none.
  const reached = text => fixture.messageDeliveries(text).map(([, session]) => session).filter(Boolean).sort();
  const post = async (text, count) => {
    await page.getByRole("textbox", { name: "Message" }).fill(text);
    await page.getByRole("button", { name: /^Send · To / }).click();
    await until(() => reached(text).length >= count, 10_000);
  };
  await line.getByText("To all agents: Opus, Codex default model", { exact: true }).waitFor();
  await post("Keep it small @claude #decision-first", 2);
  assert.deepEqual(reached("Keep it small @claude #decision-first"), [ONE, TWO]);

  await page.getByRole("radio", { name: "Codex default model" }).check({ force: true });
  await line.getByText("To Codex default model only", { exact: true }).waitFor();
  assert.ok((await page.locator("label", { has: page.getByRole("radio", { name: "Codex default model" }) }).boundingBox()).height >= 44);
  await shot("post-to-one-390-dark");
  await post("Only for you @claude", 1);
  assert.deepEqual(reached("Only for you @claude"), [TWO]);

  own(1, { status: "ended" });
  own(2, { status: "ended" });
  await line.getByText("No agent can take a message now").waitFor();
  const refused = await page.evaluate(body => fetch("/api/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.status),
    { project: fixture.project, target: "all", body: "anyone?", thread: fixture.threads[0].id, channel: true });
  assert.equal(refused, 409);
  assert.deepEqual(fixture.messageDeliveries("anyone?"), []);
  assert.ok(await cards.isVisible());
});
