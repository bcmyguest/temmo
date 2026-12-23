// Approve and land works in any project's repository: the list, the diff and the merge run in that project's checkout,
// into its own default branch, with only that project's task reviews as approval.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { loadProjects } from "../lib/config.ts";
import { listProjects } from "../lib/pr-flow.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SHA = "a".repeat(40);
const origin = "http://127.0.0.1:8796";
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const accepted = { id: "build-a", review: { branch: "team/x", commit: SHA, decision: { action: "accept", at: 1, by: "operator" } } };
const row = (number) => ({ number, title: "PR " + number, url: "u", headRefName: "team/x", headRefOid: SHA, additions: 1, deletions: 0, statusCheckRollup: green });
const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

// gh as each checkout answers it: its repository, or the error a folder without one gives.
function github(repos) {
  const calls = [];
  const run = async (file, argv, { cwd }) => {
    calls.push({ cwd, argv });
    const repo = repos[cwd];
    if (argv[0] === "repo") return repo.error ? { status: 1, stdout: "", stderr: repo.error } : ok({ nameWithOwner: repo.name, defaultBranchRef: { name: repo.base }, viewerPermission: repo.permission ?? "ADMIN" });
    return ok(repo.prs);
  };
  return { run, calls };
}

test("each project lists the PRs into its own default branch, approved by its own reviews only", async () => {
  const { run, calls } = github({ "/a": { name: "o/a", base: "main", prs: [row(7)] }, "/b": { name: "o/b", base: "master", prs: [row(7)] } });
  const flow = await listProjects({ run }, [{ project: "a", cwd: "/a", tasks: [accepted] }, { project: "b", cwd: "/b", tasks: [] }], {});
  assert.deepEqual(flow.prs.map(pr => [pr.project, pr.repo, pr.number, pr.approved]), [["a", "o/a", 7, true], ["b", "o/b", 7, false]]);
  assert.deepEqual(flow.repos, [{ project: "a", repo: "o/a", base: "main" }, { project: "b", repo: "o/b", base: "master" }]);
  const bases = calls.filter(call => call.argv[0] === "pr").map(call => [call.cwd, call.argv[call.argv.indexOf("--base") + 1]]);
  assert.deepEqual(bases, [["/a", "main"], ["/b", "master"]]);
});

test("a project that cannot be listed says why and leaves the others listed", async () => {
  const { run } = github({ "/a": { name: "o/a", base: "main", prs: [row(7)] }, "/b": { error: "HTTP 502" } });
  const flow = await listProjects({ run }, [{ project: "a", cwd: "/a", tasks: [] }, { project: "b", cwd: "/b", tasks: [] }, { project: "gone", cwd: "", tasks: [] }], {});
  assert.equal(flow.prs.length, 1);
  assert.match(flow.repos[1].error, /HTTP 502/);
  assert.match(flow.repos[2].error, /checkout is unavailable/);
});

test("mergeable leaves out folders without a repository and read-only repositories, never a failed read", async () => {
  const { run } = github({
    "/scratch": { error: "failed to run git: fatal: not a git repository" }, "/local": { error: "no git remotes found" },
    "/upstream": { name: "x/y", base: "main", permission: "READ", prs: [row(1)] }, "/b": { error: "HTTP 502" },
  });
  const projects = ["/scratch", "/local", "/upstream", "/b"].map(cwd => ({ project: cwd.slice(1), cwd, tasks: [] }));
  const flow = await listProjects({ run, mergeable: true }, projects, {});
  assert.deepEqual(flow.repos.map(repo => repo.project), ["b"]);
  assert.deepEqual(flow.prs, []);
  assert.equal((await listProjects({ run }, projects, {})).repos.length, 4, "a project's own page still says why");
});

async function server(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-pr-projects-");
  const config = path.join(home, ".config", "temmo");
  mkdirSync(config, { recursive: true });
  const roots = Object.fromEntries(["one", "two"].map(name => [name, path.join(home, name)]));
  for (const root of Object.values(roots)) mkdirSync(root);
  writeFileSync(path.join(config, "projects.json"), JSON.stringify(Object.entries(roots).map(([project, root]) => ({ project, root, url: fake.url, peers: "claude" }))));
  const env = { HOME: home, PATH: process.env.PATH, TEMMO_STATE_DIR: path.join(home, "state"), XDG_RUNTIME_DIR: path.join(home, "run") };
  const calls = [];
  const prFlow = {
    flow: async () => { calls.push(["host"]); return { prs: [] }; },
    projects: async (projects, _env, mergeable) => { calls.push(["projects", projects.map(entry => entry.cwd), mergeable]); return { repos: [], prs: [] }; },
    diff: async (number, cwd) => { calls.push(["diff", number, cwd]); return { files: [] }; },
    approveAndLand: async (number, headSha, _tasks, _env, _gate, _direct, cwd) => { calls.push(["land", number, cwd]); return { action: "merged", detail: "" }; },
  };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, prFlow });
  t.after(() => ui.close());
  const get = (query) => new Request(origin + "/api/pr-flow" + query);
  const land = (body) => ui.handle(new Request(origin + "/api/pr-land", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }), "pr-land");
  return { ui, calls, roots, get, land };
}

test("the API lists, diffs and lands in the named project's checkout", async (t) => {
  const { ui, calls, roots, get, land } = await server(t);
  assert.equal((await ui.prFlow(get("?project=two"))).status, 200);
  assert.equal((await ui.prFlow(get("?all=1"))).status, 200);
  assert.equal((await ui.prDiff(get("/diff?number=7&project=two"))).status, 200);
  assert.equal((await land({ project: "two", number: 7, headSha: SHA })).status, 201);
  assert.deepEqual(calls, [["projects", [roots.two], false], ["projects", [roots.one, roots.two], true], ["diff", 7, roots.two], ["land", 7, roots.two]]);
});

test("an unknown project lands nothing, rather than falling back to the host checkout", async (t) => {
  const { calls, land } = await server(t);
  assert.equal((await land({ project: "three", number: 7, headSha: SHA })).status, 400);
  assert.deepEqual(calls, []);
});
