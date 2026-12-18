// request_pr when origin's branch has commits the sandbox head lacks: the head goes to <branch>-r<n>, never force-pushed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execRun, requestLand } from "../lib/land.ts";
import { pushSessionPr } from "../lib/sandbox-pr.ts";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const OLD = "https://github.com/acme/demo/pull/5";
const NEW = "https://github.com/acme/demo/pull/9";
const REJECTED = (dst) => ({ status: 1, stdout: "", stderr: ` ! [rejected]        feat/x -> ${dst} (non-fast-forward)\n` });

// git push answers per destination; gh pr list answers from open (head and url), gh pr create answers NEW.
function fakeRun({ branch = "feat/x", rejected = [], open = [] } = {}) {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    const head = argv[argv.indexOf("--head") + 1];
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify(open.filter((o) => o.head === head).map((o) => ({ url: o.url }))));
    if (file === "gh" && argv[1] === "create") return ok(`${NEW}\n`);
    if (file === "gh") return ok();
    if (argv[0] === "rev-parse" && argv.includes("--abbrev-ref")) return ok(`${branch}\n`);
    if (argv[0] === "push") {
      const dst = argv[2].split(":")[1].replace("refs/heads/", "");
      return rejected.includes(dst) ? REJECTED(dst) : ok();
    }
    if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main.."))) return ok("add one.txt\n");
    if (argv[0] === "log") return ok("add one.txt\n");
    return execRun(file, argv, options);
  };
  return { run, calls };
}

const pushes = (calls) => calls.filter((c) => c[0] === "git" && c[1] === "push");

test("a rejected head goes to <branch>-r1, supersedes the open PR, and nothing is force-pushed", async () => {
  const { run, calls } = fakeRun({ rejected: ["feat/x"], open: [{ head: "feat/x", url: OLD }] });
  const result = await requestLand("feat/x", { run, cwd: "/work", newBranchOnRewrite: true });
  assert.deepEqual(result, { url: NEW, created: true, branch: "feat/x-r1", previous: "feat/x", supersedes: OLD });
  assert.deepEqual(pushes(calls).map((c) => c[3]), ["refs/heads/feat/x:refs/heads/feat/x", "refs/heads/feat/x:refs/heads/feat/x-r1"]);
  assert.equal(pushes(calls).some((c) => c.includes("--force") || c.some((a) => a.startsWith("+"))), false);
});

const closes = (calls) => calls.filter((c) => c[0] === "gh" && c[1] === "pr" && c[2] === "close");

test("the new -r PR closes every open PR it supersedes: the base branch and each lower -r branch", async () => {
  const R1 = "https://github.com/acme/demo/pull/7";
  const { run, calls } = fakeRun({ rejected: ["feat/x", "feat/x-r1"], open: [{ head: "feat/x", url: OLD }, { head: "feat/x-r1", url: R1 }] });
  const result = await requestLand("feat/x", { run, cwd: "/work", newBranchOnRewrite: true });
  assert.equal(result.url, NEW);
  assert.equal(result.supersedes, OLD);
  assert.deepEqual(closes(calls).map((c) => [c[3], c.at(-1)]), [[OLD, `Superseded by ${NEW}`], [R1, `Superseded by ${NEW}`]]);
});

test("a push that needs no new branch closes nothing", async () => {
  const { run, calls } = fakeRun({ open: [{ head: "feat/x", url: OLD }] });
  await requestLand("feat/x", { run, cwd: "/work", newBranchOnRewrite: true });
  assert.equal(closes(calls).length, 0);
});

test("request_pr through pushSessionPr names the new branch and the PR it supersedes", async () => {
  const { run } = fakeRun({ rejected: ["feat/x"], open: [{ head: "feat/x", url: OLD }] });
  const { verify, ...opened } = await pushSessionPr({ cwd: "/nowhere", note: "npm test: 12 pass", run });
  assert.deepEqual(opened, { url: NEW, created: true, branch: "feat/x-r1", previous: "feat/x", supersedes: OLD });
  // pushSessionPr also returns the recorded verify (step 2); /nowhere has no HEAD to verify, so it is not ok here.
  assert.equal(verify.ok, false);
});

test("the next free -r number is used when -r1 is taken", async () => {
  const { run } = fakeRun({ rejected: ["feat/x", "feat/x-r1"] });
  const result = await requestLand("feat/x", { run, cwd: "/work", newBranchOnRewrite: true });
  assert.equal(result.branch, "feat/x-r2");
  assert.equal(result.supersedes, undefined);
});

test("when every -r<n> name is taken the refusal says so, and nothing is forced", async () => {
  const taken = ["feat/x", ...Array.from({ length: 9 }, (_, i) => `feat/x-r${i + 1}`)];
  const { run, calls } = fakeRun({ rejected: taken });
  await assert.rejects(requestLand("feat/x", { run, cwd: "/work", newBranchOnRewrite: true }), /9 feat\/x-r<n> branches on origin are taken/);
  assert.equal(pushes(calls).length, 10);
});

test("without newBranchOnRewrite a rejected push still fails with the non-fast-forward cause", async () => {
  const { run, calls } = fakeRun({ rejected: ["feat/x"] });
  await assert.rejects(requestLand("feat/x", { run, cwd: "/work" }), /non-fast-forward/);
  assert.equal(pushes(calls).length, 1);
});

test("a fast-forward push is unchanged: no branch is named and no supersession is reported", async () => {
  const { run, calls } = fakeRun({});
  assert.deepEqual(await requestLand("feat/x", { run, cwd: "/work", newBranchOnRewrite: true }), { url: NEW, created: true });
  assert.equal(pushes(calls).length, 1);
});
