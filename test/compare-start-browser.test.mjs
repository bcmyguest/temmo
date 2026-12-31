// "Add another agent" on the new thread screen and the attempts' cards in their thread (docs/threads.md "Compare attempts").
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

for (const [name, context] of SIZES) test("two agents start from one screen and show a card each at " + name, browserTest, async (t) => {
  const world = await compareWorld(t, context);
  const { page, starts } = world;
  const phone = Boolean(context.isMobile);
  await world.compose();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Make search fast");
  await page.getByRole("button", { name: "Add another agent" }).click();
  await page.getByRole("button", { name: "Add another agent" }).click();
  assert.equal(await page.getByRole("button", { name: "Add another agent" }).count(), 0, "three agents at most");
  await page.getByText("3 agents get the same task, each in its own sandbox and on its own branch. When you compare them, one more agent reviews the results. All use your plan.").waitFor();
  assert.equal(await world.overflow(), false);
  await world.shot("start-three-" + name);
  await page.getByRole("button", { name: "Remove agent 3" }).click();
  if (phone) assert.ok((await page.getByRole("button", { name: "Remove agent 2" }).boundingBox()).height >= 44);
  await page.getByRole("button", { name: "Branch: from main" }).click();
  await page.getByRole("option", { name: /release\/2\.0/ }).first().click();
  await world.shot("start-two-" + name);
  await page.getByRole("button", { name: "Start 2 agents" }).click();

  const cards = page.getByRole("region", { name: "Attempts" });
  await cards.locator('[data-attempt="2"][data-phase="working"][data-place="sandbox"]').waitFor();
  assert.deepEqual(starts.map(start => [start.harness, start.place, start.attempt.n]), [["claude", "openshell", 1], ["codex", "openshell", 2]]);
  assert.equal(starts[0].base, starts[1].base);
  assert.match(starts[0].base, /^[0-9a-f]{40}$/);
  assert.match(await cards.innerText(), /0 of 2 agents finished/);
  assert.match(await cards.locator('[data-attempt="1"]').innerText(), /^Opus\s+In a sandbox · working · updated/);
  assert.equal(await world.overflow(), false);
  await world.shot("working-" + name);

  world.finish(1);
  world.finish(2, "error", "The build ran out of memory");
  await cards.getByText("1 finished; Codex default model did not").waitFor();
  assert.match(await cards.locator('[data-attempt="2"]').innerText(), /failed: The build ran out of memory/);
  await world.shot("stopped-" + name);
  assert.deepEqual(world.problems, []);
});

test("without a sandbox nothing starts until one answer covers all agents", browserTest, async (t) => {
  const { page, starts, compose, shot } = await compareWorld(t, DARK_PHONE, { sandbox: false });
  await compose();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Make search fast");
  await page.getByRole("button", { name: "Add another agent" }).click();
  await page.getByRole("heading", { name: "No sandbox for these agents" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Start 2 agents" }).isDisabled(), true);
  await shot("no-sandbox-390-dark");
  await page.getByRole("button", { name: "Run on this machine, no sandbox" }).click();
  await page.getByText("each in its own worktree on this machine").waitFor();
  assert.equal(starts.length, 0);
  await page.getByRole("button", { name: "Start 2 agents" }).click();
  await page.locator('[data-attempt="2"][data-place="host"]').waitFor();
  assert.deepEqual(starts.map(start => start.place), ["worktree", "worktree"]);
  assert.match(await page.locator('[data-attempt="1"]').innerText(), /On this machine, no sandbox/);
});

test("a refused start keeps the other, and a failed request reopens the screen with the reason", browserTest, async (t) => {
  const { page, compose, starts } = await compareWorld(t, DARK_PHONE, { answer: input => (input.harness === "codex" ? { status: 409, body: { error: "Codex has no login" } } : null) });
  await compose();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Make search fast");
  await page.getByRole("button", { name: "Add another agent" }).click();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/api/compare", async route => { await held; await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "The session runner is unavailable" }) }); }, { times: 1 });
  const send = page.getByRole("button", { name: "Start 2 agents" });
  await send.click();
  await page.getByText("Starting 2 agents…").waitFor();
  assert.equal(await send.isDisabled(), true, "locked on the first tap");
  release();
  await page.getByText("The session runner is unavailable").waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Prompt" }).inputValue(), "Make search fast");
  // By keyboard from here.
  await send.press("Enter");
  await page.locator('[data-attempt="2"][data-phase="refused"]').getByText(/did not start: Codex has no login/).waitFor();
  await page.locator('[data-attempt="1"][data-phase="working"]').waitFor();
  await until(() => starts.length === 2, "both asked");
});

test("two attempts by the same agent are named after their models", browserTest, async (t) => {
  const { page, compose, shot } = await compareWorld(t, DARK_PHONE);
  await compose();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Make search fast");
  await page.getByRole("button", { name: "Add another agent" }).click();
  await page.getByRole("listitem", { name: "Agent 2" }).getByRole("button", { name: /^Model:/ }).click();
  await page.getByRole("group", { name: /Claude/ }).getByRole("option", { name: "sonnet" }).click();
  await page.getByRole("button", { name: "Start 2 agents" }).click();
  await page.getByRole("heading", { name: "Opus" }).waitFor();
  await page.getByRole("heading", { name: "Sonnet" }).waitFor();
  await shot("same-agent-390-dark");
});
