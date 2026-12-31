// The context limit of a Claude session: the smaller of the model's window and the auto-compact window its settings give it.
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { claudeCompactWindow } from "../lib/claude-settings.ts";
import { sessionLabel } from "../lib/config.ts";
import { cardContext, sessionContext } from "../lib/session-context.ts";
import { recordSession, writeOwned } from "../lib/sessions/registry.ts";
import { claudeLaunch, reportContext } from "../lib/usage.ts";
import { contextDetail, contextMeter } from "../web/lib/context-view.js";
import { tempDir } from "./helpers/tmp.mjs";

const MODEL = "claude-opus-5-5";

function setup(t) {
  const dir = tempDir(t, "temmo-limit-");
  const home = join(dir, "home"), repo = join(dir, "repo"), managedDir = join(dir, "managed");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const put = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value)); return file; };
  const env = { HOME: home };
  return {
    dir, home, repo, env, put,
    user: value => put(join(home, ".claude", "settings.json"), value),
    project: value => put(join(repo, ".claude", "settings.json"), value),
    local: value => put(join(repo, ".claude", "settings.local.json"), value),
    managed: (value, name = "managed-settings.json") => put(join(managedDir, name), value),
    window: (options = {}) => claudeCompactWindow({ folder: repo, model: MODEL, env, managedDir, ...options }),
    async session(harness, { tokens = 120_000, window, model = MODEL, owned, sandbox, launch } = {}) {
      const session = sessionLabel(harness + "-session");
      const cfg = { enabled: true, stateDir: join(dir, "state"), project: "demo", peer: harness, session };
      await recordSession(cfg, { id: harness + "-session", cwd: repo, harness, event: "SessionStart", name: "demo", model, sandbox });
      if (owned) writeOwned(cfg, { label: session, address: `${harness}#${session}`, peer: harness, session, status: "idle", cwd: repo, model, ...owned });
      await reportContext(cfg, tokens, { window, claude: launch });
      return [cfg, { peer: harness, session, harness, model }, env];
    },
  };
}

test("each settings file counts, and the highest one that sets a window decides", (t) => {
  const s = setup(t);
  assert.equal(s.window(), null, "no file, no setting");
  s.user({ autoCompactWindow: 250_000 });
  assert.equal(s.window(), 250_000);
  s.project({ autoCompactWindow: 300_000 });
  assert.equal(s.window(), 300_000);
  s.local({ autoCompactWindow: 350_000 });
  assert.equal(s.window(), 350_000);
  s.managed({ autoCompactWindow: 400_000 });
  assert.equal(s.window(), 400_000);
  s.managed({ autoCompactWindow: 450_000 }, "managed-settings.d/20-later.json");
  s.managed({ autoCompactWindow: 425_000 }, "managed-settings.d/10-early.json");
  assert.equal(s.window(), 450_000, "a later drop-in replaces an earlier one");
});

test("the environment variable beats every file, and a settings file's env beats the session's own", (t) => {
  const s = setup(t);
  s.managed({ autoCompactWindow: 400_000 });
  const launch = value => ({ launch: claudeLaunch({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: value }) });
  assert.equal(s.window(launch("150000")), 150_000);
  assert.equal(s.window(launch("180k")), 180_000);
  assert.equal(s.window(launch("5000")), 100_000, "raised to the minimum");
  assert.equal(s.window(launch("soon")), 400_000, "an unusable value is ignored");
  s.user({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" } });
  assert.equal(s.window(launch("150000")), 200_000);
});

test("auto-compact off leaves no limit, whichever switch turned it off", (t) => {
  const s = setup(t);
  s.user({ autoCompactWindow: 250_000, autoCompactEnabled: false });
  assert.equal(s.window(), null);
  s.project({ autoCompactEnabled: true });
  assert.equal(s.window(), 250_000, "the project's true outranks the user's false");
  assert.equal(s.window({ launch: claudeLaunch({ DISABLE_AUTO_COMPACT: "1" }) }), null);
  s.user({ autoCompactWindow: 250_000, env: { DISABLE_COMPACT: "1" } });
  assert.equal(s.window(), null);
});

test("a window saved for the model beats the general one in its file, and auto means none", (t) => {
  const s = setup(t);
  s.user({ autoCompactWindow: 250_000, modelSettings: { [MODEL]: { autoCompactWindow: 500_000 } } });
  assert.equal(s.window(), 500_000);
  assert.equal(s.window({ model: MODEL + "-20260901" }), 500_000);
  assert.equal(s.window({ model: "claude-sonnet-5-5" }), 250_000);
  s.project({ autoCompactWindow: 300_000 });
  assert.equal(s.window(), 300_000, "a higher file's general window wins");
  s.local({ modelSettings: { [MODEL]: { autoCompactWindow: "auto" } } });
  assert.equal(s.window(), null);
});

test("a worktree uses its main checkout's local file and its own shared file", (t) => {
  const s = setup(t);
  const tree = join(s.dir, "tree");
  s.put(join(tree, ".git"), `gitdir: ${s.repo}/.git/worktrees/tree\n`);
  s.put(join(tree, ".claude", "settings.json"), { autoCompactWindow: 300_000 });
  assert.equal(s.window({ folder: tree }), 300_000);
  s.local({ autoCompactWindow: 350_000 });
  assert.equal(s.window({ folder: tree }), 350_000);
});

test("a broken file means no setting, and a changed file is read again", (t) => {
  const s = setup(t);
  const file = s.user("{ \"autoCompactWindow\": 2500");
  assert.equal(s.window(), null);
  for (const value of ["[]", "null", { autoCompactWindow: "250000", modelSettings: 3, env: [] }, { autoCompactWindow: 50 }]) {
    s.user(value);
    assert.equal(s.window(), null, JSON.stringify(value));
  }
  s.user({ autoCompactWindow: 250_000 });
  assert.equal(s.window(), 250_000);
  s.user({ autoCompactWindow: 260_000 });
  utimesSync(file, new Date(), new Date(Date.now() + 5_000));
  assert.equal(s.window(), 260_000);
});

test("the shown limit is the smaller window, and the model's own stays as a second number", async (t) => {
  const s = setup(t);
  const args = await s.session("claude");
  assert.deepEqual(cardContext(...args), { context: { tokens: 120_000, window: 1_000_000 } }, "no setting, today's number");
  s.user({ autoCompactWindow: 250_000 });
  assert.deepEqual(cardContext(...args), { context: { tokens: 120_000, window: 250_000, modelWindow: 1_000_000 } });
  s.user({ autoCompactWindow: 2_000_000 });
  assert.deepEqual(cardContext(...args), { context: { tokens: 120_000, window: 1_000_000 } }, "capped at the model's window");
});

test("the hook's launch facts name the project folder and the config dir", async (t) => {
  const s = setup(t);
  const other = join(s.dir, "other"), config = join(s.dir, "config");
  s.put(join(config, "settings.json"), { autoCompactWindow: 220_000 });
  const args = await s.session("claude", { launch: claudeLaunch({ CLAUDE_PROJECT_DIR: other, CLAUDE_CONFIG_DIR: config, SECRET: "x" }) });
  const context = sessionContext(...args);
  assert.equal(context.window, 220_000);
  assert.equal("claude" in context, false, "the launch facts stay on the server");
  s.put(join(other, ".claude", "settings.json"), { autoCompactWindow: 210_000 });
  assert.equal(sessionContext(...args).window, 210_000);
});

test("a sandboxed session ignores the host's own files and keeps its checkout's shared one", async (t) => {
  const s = setup(t);
  s.user({ autoCompactWindow: 250_000 });
  s.local({ autoCompactWindow: 260_000 });
  for (const how of [{ owned: { place: "openshell" } }, { sandbox: true }]) {
    s.project({});
    const args = await s.session("claude", how);
    assert.deepEqual(cardContext(...args), { context: { tokens: 120_000, window: 1_000_000 } }, JSON.stringify(how));
    s.project({ autoCompactWindow: 300_000 });
    assert.equal(sessionContext(...args).window, 300_000);
  }
});

test("a Codex session keeps the window it reports", async (t) => {
  const s = setup(t);
  s.user({ autoCompactWindow: 100_000 });
  const args = await s.session("codex", { tokens: 12_000, window: 258_400, model: "gpt-6.2-sol" });
  assert.deepEqual(cardContext(...args), { context: { tokens: 12_000, window: 258_400 } });
});

test("the meter, its colours and the sheet's sentences follow the limit", () => {
  const context = { tokens: 210_000, window: 250_000, modelWindow: 1_000_000 };
  assert.deepEqual([contextMeter(context).percent, contextMeter(context).text], [84, "210k of 250k · 84%"]);
  assert.notEqual(contextMeter(context).level, contextMeter({ ...context, window: 1_000_000 }).level, "amber at the limit, not at the model's window");
  assert.deepEqual(contextDetail(context), { usage: "210k of 250k before it compacts · 84%", model: "The model's own maximum is 1M." });
  assert.deepEqual(contextDetail({ tokens: 12_000, window: 258_400 }), { usage: "Tokens in context: 12k of 258k · 5%", model: "" });
  assert.deepEqual(contextDetail(), { usage: "No usage reported yet.", model: "" });
});
