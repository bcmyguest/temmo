// The whole way from finished agents to a merged pull request: Compare, Try it, Keep, Create PR; and the steps each card marks. GitHub is a fake gh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { broadcastTopic, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";
import { addOrigin, fakeGitHub, storeOf } from "./helpers/fake-github.mjs";
import { sessionProcess } from "./helpers/preview-session.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const NATIVE = { claude: ["CLAUDE_CODE_SESSION_ID", "finish-native-claude"], codex: ["CODEX_THREAD_ID", "finish-native-codex"] };
const labelOf = harness => sessionLabel(NATIVE[harness][1]);
const AGENTS = [["claude", 1], ["codex", 2]];
async function stepsOf(page, n) {
  const steps = page.locator(`[data-attempt="${n}"]`).getByRole("list", { name: "Steps" });
  await steps.waitFor();
  return steps.getByRole("listitem").allTextContents();
}

for (const [size, context] of [SIZES[0], SIZES[2]]) test("finish, compare, try, keep and open the pull request at " + size, browserTest, async (t) => {
  const github = fakeGitHub(t);
  let world;
  const onStart = ({ harness, branch, base, attempt }) => {
    execFileSync("git", ["worktree", "add", "-q", "-b", branch, join(world.fixture.stateDir, "wt-" + attempt.n), base], { cwd: world.root });
    return { nativeId: NATIVE[harness][1], place: "host", label: labelOf(harness), session: labelOf(harness), address: harness + "#" + labelOf(harness) };
  };
  world = await compareWorld(t, context, { onStart, extra: { storeOf, previewAddress: () => "127.0.0.1" } });
  const { fixture, page } = world;
  const shot = (step, name) => world.shot(`flow-${size}-${step}-${name}`);
  const [thread] = fixture.threads;
  Object.assign(thread, { branch: "", worktree: "", prs: [] });
  addOrigin(t, world.root);
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), JSON.stringify({ previews: true }));
  await world.begin("Make search fast");
  thread.sessions = AGENTS.map(([harness]) => harness + "#" + labelOf(harness));
  for (const [harness, n] of AGENTS) {
    world.work(n, { [`src/${n}.ts`]: "one\n" });
    world.finish(n);
    const [variable, native] = NATIVE[harness];
    await recordSession({ ...world.cfg(), peer: harness, peers: [harness], session: labelOf(harness) }, { id: native, cwd: process.cwd(), harness, event: "owned", proc: { pid: process.pid, start: processStart(process.pid) } });
    const { port } = await sessionProcess(t, { label: { [variable]: native }, detached: true });
    const id = `${n}`.repeat(12);
    fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "approval", from: harness, session: labelOf(harness), harness, id, tool: "open_preview", summary: "x", port, reason: "The search page", expiresAt: Date.now() + 120_000 }));
    await page.getByRole("button", { name: "Open preview" }).first().waitFor();
    assert.equal(await page.evaluate(async body => (await fetch("/api/approve", { method: "POST", headers: { "content-type": "application/json" }, body })).status, JSON.stringify({ project: fixture.project, id, decision: "allow" })), 201);
    await page.locator(`[data-preview="${id}"]`).getByRole("link", { name: "Open preview" }).waitFor();
  }
  await page.locator('[data-attempt="2"][data-phase="finished"]').waitFor();
  assert.deepEqual(await stepsOf(page, 1), ["Build, done", "Check", "Review", "Land"], "no check and no review ran");
  await shot(1, "finished");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("tab", { name: "Try it" }).waitFor();
  await shot(2, "compare");
  await page.getByRole("tab", { name: "Try it" }).click();
  await page.getByRole("button", { name: "Switch to Opus" }).click();
  await page.getByRole("link", { name: "Open Opus" }).waitFor();
  await shot(3, "try");
  await page.getByRole("button", { name: "Keep Opus" }).click();
  await page.getByRole("button", { name: "Yes, keep Opus" }).click();
  await page.getByRole("button", { name: "Create PR" }).waitFor();
  await shot(4, "kept");
  assert.equal(github.calls(), "");
  await page.getByRole("button", { name: "Create PR" }).click();
  await until(() => thread.prs.length === 1, "the pull request");
  await page.getByRole("link", { name: /^(PR #21 is open|.*pull\/21)$/ }).waitFor();
  await shot(5, "pr-open");
  await page.getByRole("button", { name: /^Back/ }).click();
  assert.deepEqual(await stepsOf(page, 1), ["Build, done", "Check", "Review", "Land"], "an open pull request has not landed");
  thread.prs = [{ ...thread.prs[0], state: "merged" }];
  fixture.releaseThreads();
  await page.locator('[data-attempt="1"]').getByText("kept and merged").waitFor();
  assert.deepEqual(await stepsOf(page, 1), ["Build, done", "Check", "Review", "Land, done"]);
  assert.deepEqual(await stepsOf(page, 2), ["Build, done", "Check", "Review", "Land"], "the other one did not land");
  await shot(6, "merged");
  assert.equal(await world.overflow(), false);
  assert.deepEqual(world.problems, []);
});

test("Review is marked once the reviewer answered, not while it reads", browserTest, async (t) => {
  const world = await compareWorld(t, DARK_PHONE);
  const { page } = world;
  await world.begin("Make search fast");
  for (const n of [1, 2]) { world.work(n, { [`src/${n}.ts`]: "one\n" }); world.finish(n); }
  const compare = page.getByRole("button", { name: "Compare", exact: true });
  const back = page.getByRole("button", { name: /^Back/ });
  await compare.click();
  await page.getByRole("heading", { name: "A reviewer is comparing the results" }).waitFor();
  await back.click();
  assert.deepEqual(await stepsOf(page, 1), ["Build, done", "Check", "Review", "Land"]);
  await compare.click();
  await world.review({ rows: [["How", "a", "b"]], pick: 2, why: "Smaller.", instead: "Choose {1} for speed." });
  await page.getByRole("region", { name: "Suggestion" }).getByRole("heading", { name: "Codex default model" }).waitFor();
  await back.click();
  await page.locator('[data-attempt="1"]').getByText("Review, done").waitFor();
  assert.deepEqual(await stepsOf(page, 2), ["Build, done", "Check", "Review, done", "Land"]);
  await world.shot("steps-reviewed-390-dark");
});
