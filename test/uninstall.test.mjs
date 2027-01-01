// `temmo uninstall` on a scratch HOME: what it removes, what it names and keeps, and when it refuses.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { installCursorHooks } from "../lib/install-cursor.ts";
import { installOpenCode } from "../lib/install-opencode.ts";
import { appDir } from "../lib/npm-app.ts";
import { ensureCodexMcpServers } from "../lib/setup.ts";
import { commandFile, installCommand } from "../lib/temmo-command.ts";
import { uninstall } from "../lib/uninstall.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);

function put(file, text) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); }

/** A scratch install as setup leaves it, with the person's own settings beside Temmo's. */
function machine(t, { execStart, answer, mount = true, systemctl = () => 0 } = {}) {
  const home = tempDir(t, "temmo-uninstall-");
  const env = { HOME: home, PATH: "/usr/bin:/bin" };
  const at = (...rel) => path.join(home, ...rel);
  const app = appDir(home);
  const unit = at(".config", "systemd", "user", "temmo-runner.service");
  put(path.join(app, "package.json"), "{}");
  put(at(".local", "share", "temmo", "tasks", "demo.json"), "[]");
  put(at(".local", "state", "temmo", "postgres", "PG_VERSION"), "17");
  put(at(".config", "temmo", "bus-token"), "tk");
  put(unit, `[Service]\nExecStart=${execStart ?? `/usr/bin/node ${app}/runner/main.mjs`}\n`);
  installCommand({ env, home });
  const codexToml = at(".codex", "config.toml");
  put(codexToml, 'model = "mine"\n');
  ensureCodexMcpServers(codexToml, at(".local", "share", "temmo", "codex-plugin"));
  put(codexToml, `${readFileSync(codexToml, "utf8")}\n[tui]\nx = 1\n`);
  const hooks = at(".cursor", "hooks.json");
  put(hooks, JSON.stringify({ version: 1, hooks: { stop: [{ command: "mine" }] } }));
  put(at(".cursor", "plugins", "local", "temmo", "x"), "");
  installCursorHooks({ home, src: ROOT });
  const opencode = at(".config", "opencode", "opencode.json");
  put(opencode, JSON.stringify({ theme: "mine", mcp: { servers: { other: { command: ["x"] } } }, skills: ["/mine"] }));
  assert.equal(installOpenCode({ home, env, src: ROOT }).ok, true);

  const calls = [];
  const run = (cmd, args) => {
    const call = [cmd, ...args].join(" ");
    calls.push(call);
    if (cmd === "git") { try { return { code: 0, stdout: execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), stderr: "" }; } catch { return { code: 1, stdout: "", stderr: "" }; } }
    if (cmd === "systemctl") return { code: systemctl(args), stdout: "", stderr: "no" };
    if (call.startsWith("docker ps")) return { code: 0, stdout: "abc\n", stderr: "" };
    if (call.startsWith("docker inspect")) return { code: 0, stdout: `${mount ? at(".local", "state", "temmo", "postgres") : "/somebody/else"}\n\n`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const which = (name) => (["systemctl", "docker", "git"].includes(name) ? `/usr/bin/${name}` : "");
  const stdin = new PassThrough();
  stdin.isTTY = true;
  let text = "";
  const out = { isTTY: answer !== undefined, write: (s) => { text += s; if (s.includes("[y/N]")) setImmediate(() => stdin.write(`${answer}\n`)); } };
  const never = async () => false;
  const go = async (argv = [], options = {}) => {
    text = ""; calls.length = 0;
    const code = await uninstall(argv, { env, home, root: app, out, stdin, run, which, turns: async () => [], hold: never, release: async () => {}, runnerUp: never, ...options });
    return { code, text };
  };
  return { home, env, at, app, unit, calls, go, codexToml, hooks, opencode };
}

const changed = (m) => m.calls.filter((call) => /disable|compose .* down|daemon-reload/.test(call));

test("--yes removes what setup installed and keeps the person's data and settings", async (t) => {
  const m = machine(t);
  const { code, text } = await m.go(["--yes"]);
  assert.equal(code, 0, text);
  for (const gone of [m.app, m.unit, commandFile(m.home), m.at(".cursor", "plugins", "local", "temmo"), m.at(".config", "opencode", "plugins", "temmo.js")]) assert.equal(existsSync(gone), false, gone);
  assert.equal(readFileSync(m.codexToml, "utf8"), 'model = "mine"\n\n[tui]\nx = 1\n');
  assert.deepEqual(JSON.parse(readFileSync(m.hooks, "utf8")), { version: 1, hooks: { stop: [{ command: "mine" }] } });
  assert.deepEqual(JSON.parse(readFileSync(m.opencode, "utf8")), { theme: "mine", mcp: { servers: { other: { command: ["x"] } } }, skills: ["/mine"] });
  for (const kept of [[".local", "share", "temmo", "tasks", "demo.json"], [".local", "state", "temmo", "postgres", "PG_VERSION"], [".config", "temmo", "bus-token"]]) assert.equal(existsSync(m.at(...kept)), true, kept.join("/"));
  assert.ok(text.includes(`docker run --rm -v ${m.at(".local", "state", "temmo")}:/parent postgres:17 rm -rf /parent/postgres\n`), text);
  for (const dir of [[".local", "state", "temmo"], [".config", "temmo"], [".local", "share", "temmo", "tasks"]]) assert.ok(text.includes(`rm -rf ${m.at(...dir)}\n`));
  assert.equal(m.calls.filter((call) => call.startsWith("docker compose") && call.endsWith(" down")).length, 1);

  const again = await m.go(["--yes"]);
  assert.equal(again.code, 0);
  // The scripted docker still names the container; nothing else is left to remove.
  assert.doesNotMatch(again.text, /^ {2}- (the user service|the folder|the command|Codex|Cursor|OpenCode)/m);
});

test("without a terminal it only prints the list and the command; on one, Enter alone means no", async (t) => {
  for (const [m, said] of [[machine(t), /Nothing was removed\. To remove it, run: npx @temmo\/cli@latest uninstall --yes$/m], [machine(t, { answer: "" }), /Nothing was removed\.$/m]]) {
    const { code, text } = await m.go();
    assert.equal(code, 0);
    assert.match(text, /^ {2}- the user service temmo-runner: /m);
    assert.match(text, said);
    assert.deepEqual(changed(m), []);
    assert.equal(existsSync(m.app), true);
  }
  const yes = machine(t, { answer: "y" });
  assert.equal((await yes.go()).code, 0);
  assert.equal(existsSync(yes.app), false);
});

test("it refuses a checkout install without --checkout, drop-ins included, and never removes the checkout", async (t) => {
  const m = machine(t, { execStart: "/usr/bin/node %h/src/temmo/runner/main.mjs" });
  put(m.at("src", "temmo", "README.md"), "");
  const no = await m.go(["--yes", "--force"]);
  assert.equal(no.code, 1);
  assert.match(no.text, /Refused: temmo-runner does not run the installed app but: .*src\/temmo.* add --checkout/);
  assert.deepEqual(changed(m), []);

  const dropIn = machine(t);
  put(`${dropIn.unit}.d/deploy-tree.conf`, "[Service]\nExecStart=\nExecStart=/usr/bin/node /srv/tree/runner/main.mjs\n");
  assert.equal((await dropIn.go(["--yes"])).code, 1);
  assert.match((await machine(t).go(["--yes"], { root: ROOT })).text, /Refused: this temmo runs from the git checkout/);

  assert.equal((await m.go(["--yes", "--checkout"])).code, 0);
  assert.equal(existsSync(m.unit), false);
  assert.equal(existsSync(m.at("src", "temmo", "README.md")), true);
});

test("it refuses while a turn runs, also one that starts during the question; --force goes ahead", async (t) => {
  const m = machine(t);
  const busy = await m.go(["--yes"], { turns: async () => ["claude#1"] });
  assert.equal(busy.code, 1);
  assert.match(busy.text, /Refused: work is running and would be cut: claude#1\. .*--force/);
  let asked = 0;
  let released = 0;
  const late = await m.go(["--yes"], { turns: async () => (asked++ ? ["codex#2"] : []), release: async () => { released++; } });
  assert.deepEqual([late.code, released], [1, 1]);
  assert.deepEqual(changed(m), []);
  assert.equal((await m.go(["--yes", "--force"], { turns: async () => ["claude#1"] })).code, 0);
});

test("a service that does not stop keeps everything else in place", async (t) => {
  const m = machine(t, { systemctl: (args) => (args.includes("disable") ? 1 : 0) });
  const { code, text } = await m.go(["--yes"]);
  assert.equal(code, 1);
  assert.match(text, /failed: systemctl --user disable --now temmo-runner: no\nNothing was removed\./);
  assert.equal(existsSync(m.unit) && existsSync(m.app), true);
});

test("another install's Postgres container is never stopped", async (t) => {
  const m = machine(t, { mount: false });
  assert.equal((await m.go(["--yes"])).code, 0);
  assert.equal(m.calls.some((call) => call.startsWith("docker compose")), false);
});

test("a repo's worktrees, branches and archived refs are named with commands that remove them, and stay", async (t) => {
  const m = machine(t);
  const repo = m.at("my repo");
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=n", "-c", "user.email=e@x", ...args], { encoding: "utf8" });
  mkdirSync(repo);
  git("init", "-qb", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  git("worktree", "add", "-qb", "builder/one", m.at(".local", "state", "temmo", "worktrees", "temmo-wt-one"));
  git("branch", "mine");
  git("update-ref", "refs/temmo/archive/x", "HEAD");
  put(m.at(".config", "temmo", "projects.json"), JSON.stringify([{ project: "demo", root: repo }]));
  const { code, text } = await m.go(["--yes"]);
  assert.equal(code, 0);
  assert.equal(git("branch", "--list", "builder/one").trim().length > 0, true);
  const commands = text.split("\n").filter((line) => line.startsWith("      git ")).map((line) => line.trim());
  assert.equal(commands.length, 3, text);
  for (const command of commands) execFileSync("sh", ["-c", command]);
  assert.equal(git("for-each-ref", "--format=%(refname)").trim(), "refs/heads/main\nrefs/heads/mine");
  assert.equal(git("worktree", "list").trim().split("\n").length, 1);
});

test("the tailnet address goes only when temmo phone added it", async (t) => {
  for (const serveAdded of [true, false]) {
    const m = machine(t);
    put(m.at(".config", "temmo", "defaults.json"), JSON.stringify({ url: "x", uiOrigin: "https://box.ts.net", phone: { origin: "https://box.ts.net", serveAdded } }));
    const served = [];
    const run = (cmd, args) => {
      if (cmd !== "/x/tailscale") return { code: 0, stdout: "", stderr: "" };
      if (args[0] === "status") return { code: 0, stdout: JSON.stringify({ BackendState: "Running", Self: { DNSName: "box.ts.net." } }), stderr: "" };
      if (args.at(-1) === "off") served.push(args.join(" "));
      return { code: 0, stdout: JSON.stringify({ Web: { "box.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8795" } } } } }), stderr: "" };
    };
    const { code, text } = await m.go(["--yes"], { run, which: (name) => (name === "tailscale" ? "/x/tailscale" : "") });
    assert.equal(code, 0, text);
    assert.equal(served.length, serveAdded ? 1 : 0, text);
    assert.equal(/Tailscale: the address/.test(text), serveAdded);
  }
});

test("a drop-in folder is named before it goes, and only when there is one", async (t) => {
  const m = machine(t);
  assert.doesNotMatch((await m.go([])).text, /drop-in/);
  put(`${m.unit}.d/mine.conf`, "[Service]\nNice=5\n");
  const { code, text } = await m.go(["--yes"]);
  assert.equal(code, 0, text);
  assert.ok(text.includes(`  - the folder ${m.unit}.d, with any drop-in you wrote: mine.conf\n`), text);
  assert.equal(existsSync(`${m.unit}.d`), false);
});
