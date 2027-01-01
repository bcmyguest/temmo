// What a stranger hits first: a signed-out agent, Docker without access, no `temmo` command, and doctor's advice.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doctor } from "../lib/doctor.ts";
import { appDir } from "../lib/npm-app.ts";
import { DOCKER_ACCESS, missingPrerequisites } from "../lib/setup-prereqs.ts";
import { POSTGRES_UP } from "../lib/setup-services.ts";
import { startPostgres } from "../lib/setup-steps.ts";
import { setup } from "../lib/setup.ts";
import { NPX, commandFile, installCommand, temmoWord } from "../lib/temmo-command.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const REFUSED = { code: 1, stdout: "", stderr: "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock" };
const STOPPED = { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" };

function bin(dir, name, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(path.join(dir, name), 0o755);
}

function person(t) {
  const home = tempDir(t, "temmo-stranger-");
  const bins = path.join(home, "bin");
  mkdirSync(bins);
  return { home, bins, env: { HOME: home, PATH: `${bins}:/usr/bin:/bin`, TEMMO_PG_PORT: "1" } };
}

const which = (...bins) => (name) => (bins.includes(name) ? `/x/${name}` : "");

async function doctorLines({ env, home }, options) {
  let text = "";
  const no = async () => false;
  await doctor(["--json"], { env, home, root: ROOT, run: () => ({ code: 1, stdout: "", stderr: "" }), probes: { postgres: no, bus: no, runner: no, ui: no }, out: { write: (s) => { text += s; } }, ...options });
  return Object.fromEntries(JSON.parse(text).map((line) => [line.part, line]));
}

test("a signed-out agent is named with its sign-in command by setup and doctor", async (t) => {
  const me = person(t);
  bin(me.bins, "claude", `echo '{"loggedIn":false}'`);
  bin(me.bins, "codex", "echo 'Logged in using ChatGPT'");
  let text = "";
  const no = async () => false;
  const run = () => ({ code: 0, stdout: "", stderr: "" });
  await setup(["--no-ui", "--no-runner", "--agent", "claude,codex"], { env: me.env, home: me.home, root: ROOT, turns: async () => [], run, which: which("claude", "codex"), answers: { bus: no, runner: no, ui: no }, out: { write: (s) => { text += s; } } });
  assert.match(text, /^claude: installed; not signed in, so it cannot work yet: run claude auth login$/m);
  assert.match(text, /^codex: installed;(?!.*not signed in)/m);
  const { agents } = await doctorLines(me, { which: which("claude", "codex") });
  assert.deepEqual(agents, { part: "agents", status: "warn", found: "claude (not signed in), codex", fix: "claude auth login" });
});

test("when Docker refuses this user, every fix is the group advice; any other failure keeps its own", async (t) => {
  const me = person(t);
  const base = { env: { HOME: me.home, PATH: "/bin" }, which: which("docker", "claude"), say: () => {} };
  assert.match(missingPrerequisites({ ...base, run: () => REFUSED })[0], /refuses your user: .*usermod -aG docker \$USER.*linux-postinstall/);
  assert.match(missingPrerequisites({ ...base, run: () => STOPPED })[0], /Is the docker daemon running/);
  const { postgres } = await doctorLines(me, { which: base.which, run: () => REFUSED });
  assert.equal(postgres.fix, DOCKER_ACCESS);
  assert.equal((await doctorLines(me, { which: base.which, run: () => STOPPED })).postgres.fix, POSTGRES_UP);
});

test("setup's Postgres step returns the group advice only when Docker refused", async (t) => {
  const me = person(t);
  // pgReachable reads the port from env; a closed one that is not "external" needs the default port, so skip where 5432 answers.
  const env = { HOME: me.home, PATH: "/bin" };
  const result = await startPostgres({ env, run: () => REFUSED, which: which("docker"), say: () => {} });
  if (result.fix?.startsWith("stop the other server")) return t.skip("a server answers on port 5432");
  assert.equal(result.fix, DOCKER_ACCESS);
});

test("the temmo command runs the installed app, and a rerun rewrites only its own file", (t) => {
  const { home, env } = person(t);
  const app = path.join(appDir(home), "scripts");
  mkdirSync(app, { recursive: true });
  writeFileSync(path.join(app, "temmo.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const file = commandFile(home);
  assert.match(installCommand({ env, home }), /is not on your PATH; until it is, run: npx @temmo\/cli@latest$/);
  assert.deepEqual(JSON.parse(execFileSync(file, ["send", "a b"], { encoding: "utf8" })), ["send", "a b"]);
  const withBin = { ...env, PATH: `${path.dirname(file)}:${env.PATH}` };
  assert.equal(temmoWord(env), NPX);
  assert.equal(temmoWord(withBin), "temmo");
  assert.equal(installCommand({ env: withBin, home }), `command: temmo, in ${file}`);
});

test("another temmo, in ~/.local/bin or on PATH, is kept; npx's own does not count; npm's global one is used", (t) => {
  const there = person(t);
  bin(path.dirname(commandFile(there.home)), "temmo", "echo theirs");
  assert.match(installCommand(there), /kept .*\.local\/bin\/temmo, which setup did not write; run Temmo with: npx/);
  assert.equal(readFileSync(commandFile(there.home), "utf8"), "#!/bin/sh\necho theirs\n");

  const onPath = person(t);
  bin(onPath.bins, "temmo", "echo theirs");
  assert.match(installCommand(onPath), /kept .*\/bin\/temmo/);
  assert.equal(existsSync(commandFile(onPath.home)), false);

  const npx = person(t);
  const cache = path.join(npx.home, "node_modules", ".bin");
  bin(cache, "temmo", "echo npx");
  installCommand({ home: npx.home, env: { ...npx.env, PATH: `${cache}:${npx.env.PATH}` } });
  assert.equal(existsSync(commandFile(npx.home)), true);

  const global = person(t);
  const scripts = path.join(global.home, "lib", "node_modules", "@temmo", "cli", "scripts");
  bin(scripts, "temmo.mjs", "echo npm");
  symlinkSync(path.join(scripts, "temmo.mjs"), path.join(global.bins, "temmo"));
  assert.equal(installCommand(global), `command: temmo, from ${path.join(global.bins, "temmo")}`);
  assert.equal(temmoWord(global.env), "temmo");
});

test("doctor: the installed app is named as such, and no projects points at a git repo", async (t) => {
  const me = person(t);
  const app = appDir(me.home);
  mkdirSync(app, { recursive: true });
  writeFileSync(path.join(app, "package.json"), '{"name":"@temmo/cli","version":"9.9.9"}');
  const lines = await doctorLines(me, { which: () => "", root: app });
  assert.equal(lines.version.found, "9.9.9, the app setup installed");
  assert.match(lines.projects.fix, /^start an agent in a git repo/);

  let text = "";
  const no = async () => false;
  await doctor([], { env: me.env, home: me.home, root: app, run: () => ({ code: 1, stdout: "", stderr: "" }), which: () => "", probes: { postgres: no, bus: no, runner: no, ui: no }, out: { write: (s) => { text += s; } } });
  assert.match(text, /^config .*\[fix: npx @temmo\/cli@latest setup\]$/m, "a shell without the temmo command gets the npx form");
});

test("setup brings back the local bus its kept settings name, and leaves any other address alone", async (t) => {
  const me = person(t);
  const config = path.join(me.home, ".config", "temmo");
  const unit = path.join(me.home, ".config", "systemd", "user", "temmo-bus.service");
  mkdirSync(config, { recursive: true });
  const no = async () => false;
  const go = async (url, tokenFile) => {
    writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ url, tokenFile }));
    await setup(["--no-ui", "--no-runner", "--agent", "claude"], { env: me.env, home: me.home, root: ROOT, turns: async () => [], run: () => ({ code: 0, stdout: "", stderr: "" }), which: which("systemctl"), answers: { bus: no, runner: no, ui: no }, out: { write: () => {} } });
  };
  const own = path.join(config, "bus-token");
  writeFileSync(own, "t\n");
  await go("https://bus.example", own);
  await go("http://127.0.0.1:8899", "/elsewhere/token");
  assert.equal(existsSync(unit), false);
  await go("http://127.0.0.1:8899", own);
  assert.match(readFileSync(unit, "utf8"), /8899/);
});
