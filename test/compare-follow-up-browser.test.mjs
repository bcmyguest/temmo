// Follow-ups in a comparison, end to end: what the server keeps of a post, how the Compare screen sends one and says who got
// it, and the review that runs again on the new work.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readComparison } from "../lib/comparison.ts";
import { compareWorld, DARK_PHONE } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const heldBy = (world) => (readComparison(world.cfg(), world.fixture.threads[0].id).followUps ?? []).map(({ text, to }) => [text, to.map((item) => item.n)]);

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
