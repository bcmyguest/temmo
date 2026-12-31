// When the pull request list must not start git: a comparison nobody can see, and one that has just failed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { listProjects } from "../lib/pr-flow.ts";
import { collisionMatrixNow, resetCollisionCache } from "../lib/pr-collision.ts";

const sha = number => number.toString(16).padStart(40, "0");
const row = number => ({ number, title: "PR " + number, url: "u", headRefName: "team/" + number, headRefOid: sha(number), additions: 1, deletions: 0, statusCheckRollup: [] });
const say = stdout => ({ status: 0, stdout, stderr: "" });
const prs = [11, 12].map(number => ({ number, headSha: sha(number) }));
const soon = async () => { for (let i = 0; i < 200; i++) await turn(); };

test("two listed repositories start no comparison, and one beside an unlisted repository does", async () => {
  resetCollisionCache();
  const calls = [];
  const run = async (file, argv, options) => {
    if (file === "git") { calls.push(argv[2]); return argv[2] === "rev-parse" ? say(sha(1)) : argv[2] === "merge-tree" ? say(sha(2)) : say(""); }
    const mine = options.cwd !== "/readonly";
    if (argv[0] === "repo") return say(JSON.stringify({ nameWithOwner: "o" + options.cwd, defaultBranchRef: { name: "main" }, viewerPermission: mine ? "ADMIN" : "READ" }));
    return say(JSON.stringify([row(11), row(12)]));
  };
  const look = (cwds, held) => listProjects({ run, mergeable: true, held }, cwds.map(cwd => ({ project: cwd.slice(1), cwd, tasks: [] })), {});
  const both = await look(["/a", "/b"]);
  await look(["/a", "/b"], true);
  await soon();
  assert.deepEqual([both.prs.length, both.collisions, calls], [4, undefined, []]);
  assert.equal((await look(["/a", "/readonly"])).collisions.checking, true);
  await soon();
  assert.ok(calls.includes("merge-tree"));
});

for (const [how, fail] of [["cannot be started", () => { throw new Error("spawn git ENOENT"); }], ["cannot fetch", argv => argv[2] === "rev-parse" ? say(sha(1)) : { status: 128, stdout: "", stderr: "no network" }]]) {
  test(`a comparison whose git ${how} says so and waits a minute before the next try`, async () => {
    resetCollisionCache();
    let now = 0, broken = true, fetches = 0;
    const run = async (_file, argv) => {
      if (argv[2] === "fetch") fetches += 1;
      if (broken) return fail(argv);
      return say(argv[2] === "rev-parse" ? sha(1) : argv[2] === "merge-tree" ? sha(2) : "");
    };
    const look = async () => { const matrix = await collisionMatrixNow({ run, cwd: "/a", now: () => now }, prs); await soon(); return matrix; };
    assert.equal((await look()).checking, true);
    for (now = 3_000; now < 60_000; now += 3_000) {
      const { failed, checking } = await look();
      assert.deepEqual([failed, checking], [true, undefined]);
    }
    assert.equal(fetches, 1);
    broken = false;
    now = 61_000;
    assert.equal((await look()).checking, true);
    assert.deepEqual((await look()).mergeOrder, [11, 12]);

    // Without git, main is unknown, so no old table can be matched to it.
    if (how === "cannot be started") return;
    broken = true;
    now += 6 * 60_000;
    assert.equal((await look()).stale, true);
    const { failed, stale, mergeOrder } = await look();
    assert.deepEqual([failed, stale, mergeOrder], [true, true, [11, 12]], "an old table stays, marked");
  });
}
