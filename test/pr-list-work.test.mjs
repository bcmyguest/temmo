// How much git and gh work a look at the pull request list starts, counted in processes rather than time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { listProjects } from "../lib/pr-flow.ts";
import * as collision from "../lib/pr-collision.ts";

const sha = number => number.toString(16).padStart(40, "0");
const row = number => ({ number, title: "PR " + number, url: "u", headRefName: "team/" + number, headRefOid: sha(number), additions: 1, deletions: 0, statusCheckRollup: [] });
const say = stdout => ({ status: 0, stdout, stderr: "" });

/** A checkout with these open PRs; `gate` holds git back, `clash` names the merges that conflict. */
function checkout(numbers, { gate = Promise.resolve(), clash = () => false } = {}) {
  const calls = [];
  let commits = 1000;
  const run = async (file, argv) => {
    const [name] = file === "git" ? argv.slice(2).filter(word => !word.startsWith("user.") && word !== "-c") : argv;
    calls.push({ name, argv });
    if (name === "repo") return say(JSON.stringify({ nameWithOwner: "o/r", defaultBranchRef: { name: "main" }, viewerPermission: "ADMIN" }));
    if (name === "pr") return say(JSON.stringify(numbers.map(row)));
    if (name === "rev-parse") return say(sha(1));
    await gate;
    if (name === "merge-tree") return say(clash(argv.at(-2), argv.at(-1)) ? "CONFLICT (content)" : sha(2));
    if (name === "commit-tree") return say(sha(++commits));
    return say("");
  };
  return { run, calls, count: name => calls.filter(call => call.name === name).length };
}

/** Looks again until git's work behind the answer is in it. */
async function settledLook(look, matrixOf = found => found) {
  for (let tries = 0; tries < 1_000; tries++) {
    const found = await look(), matrix = matrixOf(found);
    if (!matrix.checking && !matrix.stale) return found;
    await turn();
  }
  throw new Error("git never finished");
}

const looks = (run, options = {}) => listProjects({ run, ...options }, [{ project: "a", cwd: "/a", tasks: [] }], {});

test("the list does not wait for git, and a second look starts no second comparison", { timeout: 10_000 }, async () => {
  collision.resetCollisionCache();
  const git = Promise.withResolvers();
  const repo = checkout([11, 12, 13], { gate: git.promise });
  const first = await looks(repo.run);
  assert.deepEqual(first.prs.map(pr => pr.number), [11, 12, 13]);
  assert.equal(first.collisions.checking, true, "an unknown table says so");
  await looks(repo.run);
  assert.equal(repo.count("fetch"), 1);
  git.resolve();
  const done = await settledLook(() => looks(repo.run), flow => flow.collisions);
  assert.deepEqual(done.collisions.mergeOrder, [11, 12, 13]);
  assert.deepEqual([repo.count("fetch"), repo.count("merge-tree"), repo.count("repo")], [2, 3, 1], "one fetch for main, one for every head, one merge a pair");
  const before = repo.calls.length;
  await looks(repo.run);
  assert.deepEqual(repo.calls.slice(before).map(call => call.name), ["pr", "rev-parse"]);
});

test("the last list comes back without asking GitHub, dated by when it was read", async () => {
  collision.resetCollisionCache();
  const repo = checkout([11]);
  assert.deepEqual((await looks(repo.run, { held: true })).repos, [], "nothing is held before the first read");
  const from = Date.now();
  await looks(repo.run);
  const before = repo.calls.length;
  const held = await looks(repo.run, { held: true });
  assert.equal(repo.calls.length, before);
  assert.deepEqual(held.prs.map(pr => pr.number), [11]);
  assert.ok(held.asOf >= from && held.asOf <= Date.now());
});

test("a moved head compares only its own pairs, and an old table with nothing moved merges nothing", async () => {
  collision.resetCollisionCache();
  const repo = checkout([]);
  const prs = [11, 12, 13, 14].map(number => ({ number, headSha: sha(number) }));
  let now = 0;
  const matrix = heads => collision.collisionMatrixNow({ run: repo.run, cwd: "/a", now: () => now }, heads);
  const settled = heads => settledLook(() => matrix(heads));
  await settled(prs);
  assert.equal(repo.count("merge-tree"), 6);
  await settled(prs.with(3, { number: 14, headSha: sha(99) }));
  assert.equal(repo.count("merge-tree"), 9);
  now = 10 * 60_000;
  assert.equal((await matrix(prs.with(3, { number: 14, headSha: sha(99) }))).stale, true, "an old table says so");
  await settled(prs.with(3, { number: 14, headSha: sha(99) }));
  assert.equal(repo.count("merge-tree"), 9);
});

test("eight pull requests with no safe order take hundreds of merges, not every permutation", async () => {
  const last = sha(18);
  const repo = checkout([], { clash: (_onto, head) => head === last });
  const prs = [11, 12, 13, 14, 15, 16, 17, 18].map(number => ({ number, headSha: sha(number) }));
  const pairs = [{ a: 11, b: 18, sameFiles: [], gitConflict: true }];
  assert.equal(await collision.resolveMergeOrder({ run: repo.run, cwd: "/a" }, sha(1), prs, pairs), null);
  assert.ok(repo.count("merge-tree") <= 8 * 2 ** 7, `${repo.count("merge-tree")} merges`);
});

test("two projects share one git process, and a comparison nobody asks about stops", { timeout: 10_000 }, async () => {
  collision.resetCollisionCache();
  let running = 0, most = 0, now = 0;
  const repo = checkout([]);
  const run = async (...args) => {
    const compares = args[1].includes("merge-tree");
    if (compares) most = Math.max(most, ++running);
    await turn();
    if (compares) running -= 1;
    return repo.run(...args);
  };
  const prs = [11, 12, 13, 14, 15].map(number => ({ number, headSha: sha(number) }));
  const look = cwd => collision.collisionMatrixNow({ run, cwd, now: () => now }, prs);
  await Promise.all([settledLook(() => look("/a")), settledLook(() => look("/b"))]);
  assert.equal(most, 1);
  await look("/c");
  while (repo.count("merge-tree") < 22) await turn();
  now = 2 * 60_000;
  await settledLook(() => collision.collisionMatrixNow({ run, cwd: "/d", now: () => now }, prs.slice(0, 2)));
  assert.ok(repo.count("merge-tree") <= 24, `${repo.count("merge-tree")} merges: ten each for a and b, then c stopped early`);
  assert.equal((await settledLook(() => look("/c"))).pairs.length, 10, "asked again, it finishes");
});
