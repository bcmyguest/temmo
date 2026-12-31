// Keeping one attempt: one question, the others close through the runner, and the choice stands.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const REVIEW = { rows: [["How it works", "An index", "The database", "A scan"]], pick: 2, why: "Smaller.", instead: "Choose {1} for speed." };

async function comparing(t, context, { agents = 2, ...options } = {}) {
  const world = await compareWorld(t, context, options);
  await world.begin("Make search fast", agents);
  for (let n = 1; n <= agents; n++) { world.work(n, { [`src/${n}.ts`]: "one\n" }); world.finish(n); }
  await world.page.getByRole("button", { name: "Compare", exact: true }).click();
  world.post = body => world.page.evaluate(async ([path, sent]) => { const answer = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) }); return { status: answer.status, body: await answer.json() }; }, ["/api/compare", { project: world.fixture.project, thread: world.fixture.threads[0].id, op: "keep", ...body }]);
  return world;
}

for (const [name, context] of SIZES) test("the suggested one is primary, and keeping it closes the other at " + name, browserTest, async (t) => {
  const world = await comparing(t, context);
  const { page } = world;
  const claude = page.getByRole("button", { name: "Keep Opus", exact: true });
  const codex = page.getByRole("button", { name: "Keep Codex default model" });
  const look = button => button.evaluate(node => getComputedStyle(node).backgroundColor);
  await codex.waitFor();
  assert.equal(await look(claude), await look(codex), "neither is primary without a suggestion");
  await world.review(REVIEW);
  await page.getByText("Suggested by a reviewer").waitFor({ timeout: 20_000 });
  assert.notEqual(await look(claude), await look(codex));
  await world.shot("keep-" + name);

  await codex.click();
  const question = page.getByRole("alertdialog");
  await question.getByText("This closes Opus. Its branch and saved work stay.").waitFor();
  const box = await question.boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - context.viewport.width / 2) < 2 && box.y > 100, "the question sits in the middle");
  await world.shot("keep-ask-" + name);
  await page.keyboard.press("Escape");
  await question.waitFor({ state: "detached" });
  assert.equal(world.closed.filter(address => address.startsWith("claude#1")).length, 0, "nothing closed before the yes");
  await codex.click();
  await question.getByRole("button", { name: "Yes, keep Codex default model" }).click();
  await page.getByText("You kept Codex default model.").waitFor();
  await page.getByText("Opus is closed. Its branch and saved work stay.").waitFor();
  assert.equal(await page.getByRole("button", { name: /^Keep / }).count(), 0);
  assert.equal(world.closed.some(address => address.startsWith("codex#")), false, "the kept one stays open");
  assert.equal(await world.overflow(), false);
  await world.shot("kept-" + name);
  const again = await world.post({ n: 1 });
  assert.deepEqual([again.status, again.body.error], [409, "You already kept Codex default model"]);
  assert.equal((await world.post({ n: 2 })).status, 409);

  if (context.isMobile) await page.getByRole("button", { name: /^Back/ }).click(); else await page.getByRole("button", { name: "Back to the thread" }).click();
  await page.locator('[data-attempt="1"]').getByText("closed, its work is saved").waitFor();
  await page.locator('[data-attempt="2"]').getByText("· kept ·").waitFor();
  await page.getByText("To Codex default model", { exact: true }).waitFor();
  await world.shot("kept-thread-" + name);
  assert.deepEqual(world.problems, []);
});

test("a close the runner refuses is shown with its reason and can be tried again", browserTest, async (t) => {
  let down = true;
  const world = await comparing(t, DARK_PHONE, { onClose: address => (down && address.startsWith("codex#") ? { status: 500, body: { error: "The sandbox did not answer" } } : null) });
  const { page } = world;
  await page.getByRole("button", { name: "Keep Opus" }).click();
  await page.getByRole("button", { name: "Yes, keep Opus" }).click();
  await page.getByText("Codex default model is still open: The sandbox did not answer").waitFor();
  await world.shot("kept-refused-390-dark");
  down = false;
  await page.getByRole("button", { name: "Close Codex default model" }).click();
  await page.getByText("Codex default model is closed.").waitFor();
  assert.deepEqual(world.problems, []);
});

test("three agents fit 360 px, and a choice ends a review that still runs", browserTest, async (t) => {
  const world = await comparing(t, { ...DARK_PHONE, viewport: { width: 360, height: 780 } }, { agents: 3 });
  const { page } = world;
  await page.locator('[data-review="running"]').waitFor({ timeout: 20_000 });
  assert.equal(await page.getByRole("button", { name: /^Keep / }).count(), 3);
  assert.equal(await world.overflow(), false);
  await world.shot("keep-three-360-dark");
  await page.getByRole("button", { name: "Keep Opus, run 1" }).click();
  await page.getByRole("button", { name: "Yes, keep Opus, run 1" }).click();
  await page.getByText("You kept Opus, run 1.").waitFor();
  assert.equal(world.closed.length >= 3, true, "both others and the reviewer");
  await page.reload();
  await page.getByText("You kept Opus, run 1.").waitFor();
  assert.equal(world.starts.length, 4, "no reviewer starts after a choice");
  assert.deepEqual(world.problems, []);
});

test("Try it opens each agent's own preview, only when all have one", browserTest, async (t) => {
  const world = await comparing(t, DARK_PHONE);
  const { page } = world;
  const open = (session, id) => ({ id, session, port: 5173, reason: "The notes page", status: "open", expiresAt: Date.now() + 3_600_000 });
  const claude = open("claude#" + "1".repeat(16), "a".repeat(12));
  // A real preview needs a listening agent; the page gets the state the server sends for one (web/server/previews.ts snapshot).
  const withPreviews = async list => {
    await page.addInitScript(previews => {
      const parse = JSON.parse;
      JSON.parse = (...args) => { const value = parse(...args); const state = value?.snapshot ?? value; if (Array.isArray(state?.agents)) state.previews = previews; return value; };
    }, list);
    await page.reload();
    await page.getByRole("tab", { name: "Code" }).waitFor();
    await page.getByRole("button", { name: /^Back/ }).click();
    await page.locator("[data-preview]").first().waitFor();
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    await page.getByRole("tab", { name: "Code" }).waitFor();
  };
  await withPreviews([claude]);
  assert.equal(await page.getByRole("tab", { name: "Try it" }).count(), 0, "one preview is not enough");
  await withPreviews([claude, open("codex#" + "2".repeat(16), "b".repeat(12))]);
  await page.getByRole("tab", { name: "Try it" }).click();
  assert.equal(await page.getByRole("link", { name: "Open Opus" }).getAttribute("href"), "/api/preview/" + "a".repeat(12));
  assert.equal(await page.getByRole("link", { name: "Open Codex default model" }).getAttribute("href"), "/api/preview/" + "b".repeat(12));
  await world.shot("try-390-dark");
});
