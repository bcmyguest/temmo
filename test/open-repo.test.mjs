import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openRepo, repoChoices } from "../lib/open-repo.ts";
import { factoryProjects } from "../lib/factory-ticks.ts";
import { tempDir } from "./helpers/tmp.mjs";

function setup(t) {
  const home = tempDir(t, "temmo-open-repo-");
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"), TEMMO_STATE_DIR: join(home, ".state", "temmo") };
  delete env.TEMMO_CONFIG_DIR;
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ url: "http://127.0.0.1:1", tokenFile: "/tmp/token", peers: "claude", factory: false }));
  const repo = (name, origin) => {
    const root = join(home, name);
    mkdirSync(root);
    execFileSync("git", ["init", "-q"], { cwd: root, env });
    if (origin) execFileSync("git", ["remote", "add", "origin", origin], { cwd: root, env });
    return root;
  };
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (argv[0] === "repo" && argv[1] === "list") return { status: 0, stdout: JSON.stringify([{ nameWithOwner: "me/cloned", pushedAt: "2026-12-01T00:00:00Z" }, { nameWithOwner: "me/fresh", pushedAt: "" }]), stderr: "" };
    if (argv[0] === "repo" && argv[1] === "clone") { mkdirSync(join(argv[3], ".git"), { recursive: true }); return { status: 0, stdout: "", stderr: "" }; }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  return { home, env, repo, run, calls, projects: () => JSON.parse(readFileSync(join(home, ".config", "temmo", "projects.json"), "utf8")) };
}

test("repo choices pair GitHub repos with their clones and list other local repos", async (t) => {
  const s = setup(t);
  s.repo("cloned", "git@github.com:me/cloned.git");
  s.repo("scratch");
  const choices = await repoChoices({ env: s.env, run: s.run });
  assert.deepEqual(choices.github.map((item) => [item.repo, item.local]), [["me/cloned", join(s.home, "cloned")], ["me/fresh", null]]);
  assert.deepEqual(choices.local.map((item) => item.root), [join(s.home, "scratch")]);
  assert.equal(choices.githubError, null);
});

test("opening a GitHub repo clones it, registers it with the bus settings and turns its factory on; it then leaves the choices", async (t) => {
  const s = setup(t);
  const opened = await openRepo({ github: "me/fresh" }, { env: s.env, run: s.run });
  assert.deepEqual([opened.project, opened.root, opened.cloned, opened.mission, opened.missionExists], ["fresh", join(s.home, "fresh"), true, "MISSION.md", false]);
  assert.ok(s.calls.some((call) => call.join(" ") === `gh repo clone me/fresh ${join(s.home, "fresh")}`));
  assert.deepEqual(s.projects(), [{ root: join(s.home, "fresh"), project: "fresh", url: "http://127.0.0.1:1", tokenFile: "/tmp/token", peers: "claude" }]);
  assert.equal(readFileSync(join(s.env.TEMMO_STATE_DIR, "fresh", "factory"), "utf8"), "on\n");
  await assert.rejects(openRepo({ root: join(s.home, "fresh") }, { env: s.env, run: s.run }), /already a project/);
});

test("opening a local repo reuses it; paths outside home, non-repos and bad names are refused", async (t) => {
  const s = setup(t);
  const root = s.repo("scratch");
  writeFileSync(join(root, "MISSION.md"), "build it\n");
  const opened = await openRepo({ root }, { env: s.env, run: s.run });
  assert.deepEqual([opened.project, opened.cloned, opened.missionExists], ["scratch", false, true]);
  await assert.rejects(openRepo({ root: "/etc" }, { env: s.env, run: s.run }), /inside the home folder/);
  mkdirSync(join(s.home, "plain"));
  await assert.rejects(openRepo({ root: join(s.home, "plain") }, { env: s.env, run: s.run }), /not the top of a git repo/);
  await assert.rejects(openRepo({ github: "../x" }, { env: s.env, run: s.run }), /owner\/name/);
  mkdirSync(join(s.home, "taken"));
  await assert.rejects(openRepo({ github: "me/taken" }, { env: s.env, run: s.run }), /exists and is not a clone/);
  assert.equal(existsSync(join(s.env.TEMMO_STATE_DIR, "taken")), false);
});

test("the built-in factories schedule ticks switched-on projects that no schedules.json entry ticks", () => {
  const projects = [{ project: "a", root: "/r/a" }, { project: "b", root: "/r/b" }, { project: "c", root: "/r/c" }];
  const entries = [{ name: "jev-factory", cwd: "/r/b", command: ["node", "/x/runner/factory-tick.mjs"] }];
  const on = { a: "on", b: "on", c: "off" };
  assert.deepEqual(factoryProjects(projects, entries, (cfg) => on[cfg.project]).map((cfg) => cfg.project), ["a"]);
});
