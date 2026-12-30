// Deploy notices are temmo's own machinery: the deployed and deferred lines travel as system
// messages from the operator address, so the chat shows the system sender, never a "You" bubble.
// A real operator message still shows as the operator's.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { DROP_IN } from "../lib/deploy-tree.ts";
import { deploy } from "../lib/land-cli.ts";
import { PACKAGE_NAME, SERVICE_ROLES, serviceName } from "../lib/names.ts";
import { parseEnvelope, sendMessage } from "../lib/messaging.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const NEW = "2".repeat(40);
const T0 = Date.parse("2026-12-05T15:06:00.000Z");
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

// Polls a completion invariant to a deadline; never a fixed sleep.
async function until(what, read) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The first bus record on the project's broadcast topic, decoded; plain text (the old sender) decodes to null. */
function notice(fake) {
  const topic = broadcastTopic("demo");
  const rec = fake.state.publishes.find((item) => item.topic === topic);
  assert.ok(rec, "a deploy line reached the bus");
  return parseEnvelope(rec.message);
}

// A scratch host with the fake bus and a scratch HOME. mode "real" runs real git in cloned repos;
// mode "drain" fakes git so a --if-moved tick can defer without a moved origin (test/deploy-drain.test.mjs).
function lab(t, fake, mode) {
  const root = realpathSync(tempDir(t, "deploy-notice-"));
  const env = peerEnv(fake, {
    peer: "operator", HOME: root, stateDir: join(root, "state"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    TEMMO_RUNNER_SOCKET: join(root, "none.sock"),
  });
  for (const role of SERVICE_ROLES) {
    const dir = join(root, "config", "systemd", "user", `${serviceName(role)}.service.d`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, DROP_IN), "[Service]\n");
  }
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env }).trim();
  const author = join(root, "author"), host = join(root, "temmo");
  mkdirSync(author);
  git(author, "init", "--quiet", "-b", "main");
  writeFileSync(join(author, "package.json"), JSON.stringify({ name: PACKAGE_NAME }));
  git(author, "add", ".");
  const commit = (subject) => { git(author, "commit", "--quiet", "--allow-empty", "-m", subject, "-m", "Body text."); return git(author, "rev-parse", "HEAD"); };
  commit("chore: base");
  git(root, "clone", "--quiet", author, host);
  const head = { value: null };
  const run = async (file, argv, { cwd } = {}) => {
    if (file !== "git") return ok();
    if (mode === "drain") {
      if (argv[0] === "symbolic-ref") return ok("main\n");
      if (argv[0] === "merge") { head.value = NEW; return ok(); }
      if (argv[0] === "rev-parse") return ok(`${argv[1] === "HEAD" ? head.value : NEW}\n`);
      return ok();
    }
    const { status, stdout, stderr } = spawnSync("git", argv, { cwd, env, encoding: "utf8" });
    return { status, stdout, stderr };
  };
  // No publish fake: deploy() posts through the real publishToOperators to the fake bus.
  const ship = async ({ args = [], inflight = async () => [], now = Date.now, wait } = {}) => {
    let output = "";
    const status = await deploy(args, { env, run, hostCheckout: host, npm: ["npm"], inflight, now, wait, out: { write: (text) => { output += text; } }, err: { write: (text) => { output += text; } } });
    assert.equal(status, 0, output);
    return output;
  };
  return { root, env, host, commit, ship };
}
test("the deployed line posts as a system message and shows the system sender in the chat", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const h = lab(t, fake, "real");
  h.commit("fix(chat): keep the draft");
  await h.ship();
  const sent = await until("the deploy line on the bus", () => notice(fake));
  // Plain text (the old sender) decodes to null: the line must be a msg envelope.
  assert.ok(sent, "the deploy line is a msg envelope, not plain channel text");
  assert.equal(sent.from, "operator");
  assert.equal(sent.to, "all");
  assert.equal(sent.system, true);
  assert.match(sent.body, /^deployed "fix\(chat\): keep the draft" \(/);

  // The project chat shows the system sender, not the operator's "You".
  const ui = createUi({ cfg: loadConfig(h.env), env: h.env });
  t.after(() => ui.close());
  const data = await stateWhere(ui, "project=demo", (d) => d.messages?.some((m) => m.body === sent.body));
  const item = (data.messages || []).find((m) => m.body === sent.body);
  assert.equal(item.from, "system");
  assert.equal(item.system, true);
  assert.equal(item.receipt, undefined, "a system notice carries no operator delivery ticks");
});

test("the deferred line posts as a system message too", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const h = lab(t, fake, "drain");
  mkdirSync(h.env.TEMMO_STATE_DIR, { recursive: true });
  writeFileSync(join(h.env.TEMMO_STATE_DIR, "deploy-last.json"),
    JSON.stringify({ at: new Date(T0 - 60_000).toISOString(), status: "deployed", line: "deployed", deployed: "1".repeat(40) }));
  const clock = { now: T0 };
  await h.ship({ args: ["--if-moved"], inflight: async () => ["claude#a"], now: () => clock.now, wait: async () => {} });
  const sent = await until("the deferred line on the bus", () => notice(fake));
  assert.ok(sent, "the deferred line is a msg envelope, not plain channel text");
  assert.equal(sent.from, "operator");
  assert.equal(sent.to, "all");
  assert.equal(sent.system, true);
  assert.equal(sent.body, `deferred: 1 turn(s) in flight (claude#a) since ${new Date(T0).toISOString()}`);
});

test("a real operator message still shows as the operator's own, from You", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator", HOME: realpathSync(tempDir(t, "operator-notice-")) });
  const operator = loadConfig(env);
  await sendMessage(operator, "all", "ship it tonight");
  const sent = parseEnvelope(fake.state.publishes.at(-1).message);
  assert.equal(sent.from, "operator");
  assert.equal(sent.system, undefined, "only temmo's own machinery carries the system flag");
  const ui = createUi({ cfg: operator, env });
  t.after(() => ui.close());
  const data = await stateWhere(ui, "project=demo", (d) => d.messages?.some((m) => m.body === "ship it tonight"));
  const item = (data.messages || []).find((m) => m.body === "ship it tonight");
  assert.equal(item.from, "operator");
  assert.equal(item.system, undefined);
});
