// From two finished agents to a pull request: compare, keep one, and open its PR with the thread's own button. Git is real, GitHub is a fake gh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { compareWorld, DARK_PHONE, SIZES } from "./helpers/compare-world.mjs";
import { addOrigin, fakeGitHub, PR, storeOf } from "./helpers/fake-github.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const SMALL = ["360-dark", { ...DARK_PHONE, viewport: { width: 360, height: 780 } }];

/** Two agents finished, each with a commit on its own branch, and a thread store that keeps what it is told. */
async function finished(t, context) {
  const github = fakeGitHub(t);
  let world;
  const onStart = ({ base, branch, attempt }) => {
    if (attempt.n) execFileSync("git", ["worktree", "add", "-q", "-b", branch, join(world.fixture.stateDir, "wt-" + attempt.n), base], { cwd: world.root });
    return {};
  };
  world = await compareWorld(t, context, { onStart, extra: { storeOf } });
  const [thread] = world.fixture.threads;
  Object.assign(thread, { branch: "", worktree: "", prs: [] });
  const origin = addOrigin(t, world.root);
  await world.begin("Make search fast");
  for (const n of [1, 2]) { world.work(n, { [`src/${n}.ts`]: "one\n" }); world.finish(n); }
  await world.page.getByRole("button", { name: "Compare", exact: true }).click();
  return { ...world, thread, github, origin };
}

async function keep(page, name) {
  await page.getByRole("button", { name: "Keep " + name }).click();
  await page.getByRole("button", { name: "Yes, keep " + name }).click();
  await page.getByText(`You kept ${name}.`).waitFor();
}

for (const [name, context] of [SMALL, ...SIZES.slice(1)]) test("a kept version gets its pull request at " + name, browserTest, async (t) => {
  const { page, github, origin, thread, starts, ...world } = await finished(t, context);
  await keep(page, "Codex default model");
  const button = page.getByRole("button", { name: "Create PR" });
  await button.waitFor();
  assert.equal(github.calls(), "", "nothing is pushed or opened before the press");
  await world.shot("pr-offered-" + name);
  const branch = starts.find(start => start.attempt.n === 2).branch;
  assert.deepEqual([thread.branch, thread.worktree], [branch, join(world.fixture.stateDir, "wt-2")]);
  writeFileSync(github.at("slow"), "");
  await button.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Opening PR…" }).waitFor({ timeout: 1_000 });
  await world.shot("pr-opening-" + name);
  execFileSync("rm", [github.at("slow")]);
  await until(() => thread.prs.length === 1);
  assert.deepEqual([thread.prs[0].number, thread.prs[0].head], [21, branch]);
  assert.match(github.calls(), new RegExp(`pr create --base main --head ${branch}`));
  assert.equal(execFileSync("git", ["-C", origin, "show", branch + ":src/2.ts"], { encoding: "utf8" }), "one\n", "the kept work reached the remote");
  await button.waitFor({ state: "detached" });
  await page.getByRole("link", { name: "PR #21 is open" }).waitFor();
  thread.prs = [{ ...thread.prs[0], state: "merged" }];
  world.fixture.releaseThreads();
  assert.equal(await page.getByRole("link", { name: "PR #21 is merged" }).getAttribute("href"), PR);
  assert.equal(await button.count(), 0);
  await world.shot("pr-merged-" + name);
  assert.equal(await world.overflow(), false);
  assert.deepEqual(world.problems, []);
});

test("a refused pull request says why and can be tried again, and files no commit holds are named", browserTest, async (t) => {
  const { page, github, thread, own, ...world } = await finished(t, SMALL[1]);
  own(1, { saved: { files: 2, names: ["a", "b"], at: Date.now() } });
  await keep(page, "Opus");
  await page.getByText("2 changed files are not committed, so a pull request would leave them out. Ask Opus to commit first.").waitFor();
  writeFileSync(github.at("refuse"), "GitHub is down");
  await page.getByRole("button", { name: "Create PR" }).click();
  await page.getByRole("alert").getByText("GitHub is down").waitFor();
  assert.equal(await page.getByRole("button", { name: "Create PR" }).isEnabled(), true);
  await world.shot("pr-refused-360-dark");
  execFileSync("rm", [github.at("refuse")]);
  await page.getByRole("button", { name: "Create PR" }).click();
  await until(() => thread.prs.length === 1);
  assert.equal(await world.overflow(), false);
});
