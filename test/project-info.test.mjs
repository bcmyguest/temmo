// Project info: display names are labels in one state file, and the sheet shows a clone's place and remote without secrets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadProjects } from "../lib/config.ts";
import { PROJECT_NAME_MAX, cleanProjectName, projectNames, publicRemote, setProjectName } from "../web/server/project-info.ts";
import { createUi } from "../web/server/ui.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ORIGIN = "http://127.0.0.1:8795";
const SECRET = "tok3n-value";

function fixture(t, options = {}) {
  const home = tempDir(t, "temmo-project-info-");
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
  const entries = ["alpha", "beta"].map(project => {
    const root = join(home, project);
    mkdirSync(root);
    return { root, project, url: "http://127.0.0.1:9", peers: "claude" };
  });
  const git = (...args) => execFileSync("git", args, { cwd: entries[0].root, env });
  git("init", "--quiet", "-b", "work");
  git("remote", "add", "origin", `https://user:${SECRET}@example.com/team/alpha.git?key=${SECRET}`);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify(entries));
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, ...options });
  t.after(() => ui.close());
  const file = join(env.TEMMO_STATE_DIR, "project-names.json");
  const get = async project => {
    const response = await ui.projectInfo(new Request(`${ORIGIN}/api/project-info?project=${project}`));
    return { status: response.status, body: await response.json() };
  };
  const post = async (body, headers = { origin: ORIGIN }) => {
    const response = await ui.projectInfo(new Request(`${ORIGIN}/api/project-info`, { method: "POST", headers: { host: "127.0.0.1:8795", "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  return { env, file, get, post, root: entries[0].root };
}

test("the sheet shows the id, clone path, default branch and a remote without credentials", async t => {
  const { get, root } = fixture(t);
  const { status, body } = await get("alpha");
  assert.equal(status, 200);
  assert.deepEqual(body, { id: "alpha", name: "", root, remote: "https://example.com/team/alpha.git", branch: "trunk" });
  assert.equal((await get("nope")).status, 404);
});

test("a remote never shows user info, a query or a fragment", () => {
  for (const [remote, shown] of [
    [`https://${SECRET}@github.com/o/r.git`, "https://github.com/o/r.git"],
    [`https://u:${SECRET}@h:8443/o/r?private_token=${SECRET}#${SECRET}`, "https://h:8443/o/r"],
    [`ssh://git:${SECRET}@h/o/r`, "ssh://h/o/r"],
    [`u:${SECRET}@h:o/r.git`, "h:o/r.git"],
    ["git@github.com:o/r.git", "github.com:o/r.git"],
    [`helper::https://u:${SECRET}@h/o/r`, ""],
    [`https://u:${SECRET}@h:port/o/r`, ""],
    ["me@corp.com@host:o/r.git", "host:o/r.git"],
    [`x-access-token:${SECRET}@github.com/o/r.git`, ""],
    [`https:u:${SECRET}@github.com/o/r`, ""],
    [`u:${SECRET}@h`, ""],
    [`us/er:${SECRET}@host:path`, ""],
    ["user name@host:p", ""],
    [`https://u:${SECRET}@h/x\nhttps://a:${SECRET}@c/d`, ""],
    [`https://us/er:${SECRET}@h/o/r`, ""],
    [`git@h:o/r\u0007${SECRET}`, ""],
    ["github.com:o/r.git", "github.com:o/r.git"],
    ["/srv/git/r.git", "/srv/git/r.git"],
    ["file:///srv/git/r.git", "file:///srv/git/r.git"],
    ["", ""],
  ]) assert.equal(publicRemote(remote), shown, remote);
});

test("a name is one plain line of capped length", () => {
  assert.equal(cleanProjectName("  My\n\tproject \u202Eevil\u2066\u200B\u0007 "), "My project evil");
  assert.equal(Array.from(cleanProjectName("🚀".repeat(PROJECT_NAME_MAX + 5))).length, PROJECT_NAME_MAX);
  assert.equal(cleanProjectName("<b>x</b>"), "<b>x</b>");
  assert.equal(cleanProjectName({}), "");
});

test("saving a name writes a private file keyed by id, and an empty name resets to the id", async t => {
  const { post, get, file } = fixture(t);
  const saved = await post({ project: "alpha", name: "Same name" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.name, "Same name");
  assert.equal((await post({ project: "beta", name: "Same name" })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { alpha: "Same name", beta: "Same name" });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await post({ project: "alpha", name: " " })).body.name, "");
  assert.equal((await get("alpha")).body.name, "");
  assert.equal((await get("beta")).body.name, "Same name");
});

test("a missing or damaged names file means ids, and the next save repairs it", t => {
  const { env, file } = fixture(t);
  assert.equal(projectNames(env).size, 0);
  mkdirSync(env.TEMMO_STATE_DIR, { recursive: true });
  for (const text of ["{", "[]", "null", "7", '{"alpha":7,"beta":"  "}']) {
    writeFileSync(file, text);
    assert.equal(projectNames(env).size, 0, text);
  }
  writeFileSync(file, "{");
  assert.equal(setProjectName(env, "alpha", "Alpha"), "Alpha");
  assert.deepEqual([...projectNames(env)], [["alpha", "Alpha"]]);
});

test("the edit needs the UI's own origin, JSON, a known project and a text name", async t => {
  const { post } = fixture(t);
  const body = { project: "alpha", name: "x" };
  assert.equal((await post(body, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post(body, {})).status, 403);
  assert.equal((await post(body, { origin: ORIGIN, "content-type": "text/plain" })).status, 415);
  assert.equal((await post({ project: "nope", name: "x" })).status, 404);
  assert.equal((await post({ project: "alpha", name: 7 })).status, 400);
  assert.equal((await post({ project: "alpha" })).status, 400);
});

test("hosted mode shows only the id and refuses the edit", async t => {
  const { get, post, env, root } = fixture(t, { hosted: true });
  setProjectName(env, "alpha", "Host label");
  const { status, body } = await get("alpha");
  assert.equal(status, 200);
  assert.deepEqual(body, { id: "alpha", name: "", hosted: true });
  assert.ok(!JSON.stringify(body).includes(root));
  assert.equal((await post({ project: "alpha", name: "x" })).status, 403);
});

test("with sign-in on, a signed-out caller can neither read nor edit", async t => {
  const { get, post } = fixture(t, { auth: { user: () => null } });
  assert.equal((await get("alpha")).status, 401);
  assert.equal((await post({ project: "alpha", name: "x" })).status, 401);
});
