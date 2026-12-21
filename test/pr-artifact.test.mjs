// Proof as a GitHub PR artifact pinned to the pushed commit, with the text proof in the body as the fallback when the
// forge has no artifacts (the preview is per-account), so a PR always opens. git and gh are faked.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { execRun } from "../lib/land.ts";
import { land } from "../lib/land-cli.ts";
import { ARTIFACT_MAX, artifactPhrase, prCoordinates, proofArtifact, publishProofArtifact } from "../lib/pr-artifact.ts";
import { requestSessionPr } from "../lib/sandbox-pr.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { git, idle, lab, until } from "./helpers/sandbox-lab.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const PR_URL = "https://github.com/acme/demo/pull/7";
const PROOF = "$ npm test\nℹ pass 12\n![settings page](https://user-images.githubusercontent.com/1/shot.png)\n";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

// gh api answers with artifactAnswer; rev-parse names SHA; a gh pr list finds no PR, so one is created.
function fakeRun({ artifactAnswer = ok("{}"), revParse = ok(`${SHA}\n`) } = {}) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "gh" && argv[0] === "api") {
      if (artifactAnswer instanceof Error) throw artifactAnswer;
      return artifactAnswer;
    }
    if (file === "gh" && argv[1] === "list") return ok("[]");
    if (file === "gh" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "git" && argv[0] === "rev-parse") return revParse;
    if (file === "git" && argv[0] === "log") return ok("Add the widget\n");
    return ok();
  };
  return { run, calls };
}

const field = (call, key) => call.find((arg) => arg.startsWith(`${key}=`))?.slice(key.length + 1);

test("prCoordinates reads github.com PR URLs only", () => {
  assert.deepEqual(prCoordinates(PR_URL), { owner: "acme", repo: "demo", number: 7 });
  assert.equal(prCoordinates("https://gitlab.com/acme/demo/-/merge_requests/7"), null);
});

test("the artifact names its commit, renders screenshots and keeps the proof verbatim in an unbreakable fence", () => {
  const proof = `${PROOF}\n\`\`\`\`\ninner fence\n\`\`\`\``;
  const body = proofArtifact({ proof, commit: SHA, branch: "feat/x" });
  assert.match(body, new RegExp(`Covers commit \`${SHA}\` on \`feat/x\``));
  assert.match(body, /## Screenshots\n\n!\[settings page\]\(https:\/\/user-images\.githubusercontent\.com\/1\/shot\.png\)/);
  assert.ok(body.includes("\`\`\`\`\`text\n"), "the fence outruns the proof's own four-backtick fence");
  assert.ok(body.includes(proof.trim()));
});

test("a long proof is clipped under the artifact cap", () => {
  const body = proofArtifact({ proof: "x".repeat(ARTIFACT_MAX * 2), commit: SHA });
  assert.ok(body.length <= ARTIFACT_MAX, `${body.length} chars`);
  assert.match(body, /Output \(clipped\)/);
});

test("publish PUTs a markdown artifact pinned to the branch head through gh api", async () => {
  const { run, calls } = fakeRun();
  const result = await publishProofArtifact({ url: PR_URL, proof: PROOF, ref: "refs/heads/feat/x", run, cwd: "/work" });
  assert.deepEqual(result, { status: "published", name: "temmo-proof", commit: SHA });
  assert.deepEqual(calls[0], ["git", "rev-parse", "--verify", "refs/heads/feat/x^{commit}"]);
  const put = calls.find((c) => c[1] === "api");
  assert.deepEqual(put.slice(0, 5), ["gh", "api", "--method", "PUT", "repos/acme/demo/pulls/7/artifacts/temmo-proof"]);
  assert.equal(field(put, "format"), "markdown");
  assert.equal(field(put, "commit_sha"), SHA);
  assert.match(field(put, "content"), /ℹ pass 12/);
  assert.match(artifactPhrase(result), /attached as PR artifact temmo-proof at 0123456789ab/);
});

test("a forge without the preview (404), any other gh failure, or a gh that cannot start degrades without throwing", async () => {
  const notFound = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" };
  const cases = [
    [fakeRun({ artifactAnswer: notFound }), /not enabled here \(gh: Not Found \(HTTP 404\)\)/],
    [fakeRun({ artifactAnswer: { status: 1, stdout: "", stderr: "gh: Validation Failed (HTTP 422)\n" } }), /HTTP 422/],
    [fakeRun({ artifactAnswer: new Error("spawn gh ENOENT") }), /ENOENT/],
  ];
  for (const [{ run }, why] of cases) {
    const result = await publishProofArtifact({ url: PR_URL, proof: PROOF, ref: "refs/heads/feat/x", run, cwd: "/work" });
    assert.equal(result.status, "unavailable");
    assert.match(result.reason, why);
    assert.match(artifactPhrase(result), /^proof stays as text in the PR body; no PR artifact: /);
  }
});

test("no gh call without a GitHub PR, a proof or a commit", async () => {
  for (const [args, reason] of [
    [{ url: "https://gitlab.com/a/b/-/merge_requests/1", proof: PROOF }, /not a github\.com PR/],
    [{ url: PR_URL, proof: "  " }, /no proof/],
    [{ url: PR_URL, proof: PROOF, revParse: { status: 128, stdout: "", stderr: "fatal" } }, /no commit/],
  ]) {
    const { run, calls } = fakeRun(args.revParse ? { revParse: args.revParse } : {});
    const result = await publishProofArtifact({ url: args.url, proof: args.proof, ref: "refs/heads/feat/x", run, cwd: "/work" });
    assert.equal(result.status, "skipped");
    assert.match(result.reason, reason);
    assert.equal(calls.some((c) => c[0] === "gh"), false);
  }
});

test("land request --proof opens the PR with the text proof even when the artifact call is refused", async (t) => {
  const dir = tempDir(t, "pr-artifact-");
  const proofFile = join(dir, "proof.txt");
  writeFileSync(proofFile, PROOF);
  const { run, calls } = fakeRun({ artifactAnswer: { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" } });
  let out = "";
  let err = "";
  const code = await land(["request", "feat/x", "--proof", proofFile], { out: { write: (s) => { out += s; } }, err: { write: (s) => { err += s; } }, run, cwd: "/work", env: { HOME: dir } });
  assert.equal(code, 0, err);
  assert.equal(out, `${PR_URL}\n`, "stdout stays the URL alone");
  assert.match(err, /proof stays as text in the PR body; no PR artifact: PR artifacts are not enabled here/);
  const create = calls.find((c) => c[0] === "gh" && c[2] === "create");
  assert.ok(create[create.indexOf("--body") + 1].includes("ℹ pass 12"), "the PR body carries the text proof");
  assert.ok(calls.indexOf(create) < calls.findIndex((c) => c[1] === "api"), "the PR opens before the artifact is tried");
});

// The runner's request_pr path, as test/sandbox-pr.test.mjs runs it: push and gh are faked, other git runs for real.
function fakeHost(artifactAnswer) {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    if (file === "gh" && argv[0] === "api") return artifactAnswer;
    if (file === "gh" && argv[1] === "list") return ok("[]");
    if (file === "gh" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "gh") return ok();
    if (argv[0] === "push") return ok();
    if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main.."))) return ok("add one.txt\n");
    return execRun(file, argv, options);
  };
  return { run, calls };
}

async function requestFromSandbox(t, artifactAnswer) {
  const host = fakeHost(artifactAnswer);
  const { fake, cfg, runner } = await lab(t, { watch: true, landRun: host.run });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const label = session.split("#")[1];
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: label }, "node --test: 3 pass", { owned: true, seconds: 20 });
  return { host, fake, result, head: git(readOwned(cfg, label).cwd, "rev-parse", "HEAD") };
}

test("request_pr attaches the proof as an artifact pinned to the pushed head and tells the agent", async (t) => {
  const { host, result, head } = await requestFromSandbox(t, ok("{}"));
  assert.equal(result.status, "done");
  assert.equal(result.artifact, `proof attached as PR artifact temmo-proof at ${head.slice(0, 12)}`);
  const put = host.calls.find((c) => c[1] === "api");
  assert.equal(field(put, "commit_sha"), head);
  assert.match(field(put, "content"), /node --test: 3 pass/);
});

test("request_pr still opens the PR with the text proof when the forge has no PR artifacts", async (t) => {
  const { host, fake, result } = await requestFromSandbox(t, { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" });
  assert.equal(result.status, "done");
  assert.equal(result.url, PR_URL);
  assert.match(result.artifact, /^proof stays as text in the PR body; no PR artifact: PR artifacts are not enabled here/);
  const create = host.calls.find((c) => c[0] === "gh" && c[2] === "create");
  assert.equal(create[create.indexOf("--body") + 1], "node --test: 3 pass");
  await until(() => fake.state.publishes.some((p) => parseWireEnvelope(p.message)?.body?.includes(`: ${PR_URL}`)), "the URL on the channel");
});
