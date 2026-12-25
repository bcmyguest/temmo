import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { checkTeamText, createPattern, listPatterns, saveTeamText, teamTemplates, teamTextOf } from "../lib/catalog/patterns.ts";
import { projectTeamsDir, teamFilePath } from "../lib/catalog/team-files.ts";
import { renameTeam, sourceLine } from "../web/lib/team-editor.js";
import { tempDir } from "./helpers/tmp.mjs";
import { scaled } from "./helpers/time.mjs";

const MODELS = { claude: ["claude-haiku-5-5"], codex: ["gpt-5"], cursor: ["deepseek-v41-flash-1017-high"] };

function setup() {
  const home = tempDir({ after }, "temmo-team-editor-");
  const root = path.join(home, "repo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([
    { root, project: "demo", url: "http://127.0.0.1:9", peers: "claude,codex,cursor" },
  ]));
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_PROJECT: "demo", TEMMO_PEER: "operator", TEMMO_PEERS: "claude,codex,cursor", TEMMO_URL: "http://127.0.0.1:9" };
  return { env, cfg: loadConfig(env), root };
}

const TEXT = `digraph pipe {
  a [agent="claude", prompt="A."];
  b [agent="codex", prompt="B."];
  a -> b [on="go"];
  b -> done [on="finish"];
}
`;

test("checkTeamText returns the pattern, or the error with its line, without writing", () => {
  const { cfg } = setup();
  const good = checkTeamText(cfg, "pipe", TEXT);
  assert.equal(good.ok, true);
  assert.equal(good.pattern.roles[1].harness, "codex");
  const bad = checkTeamText(cfg, "pipe", TEXT.replace('agent="codex"', 'agent="gemini"'));
  assert.equal(bad.ok, false);
  assert.equal(bad.line, 3);
  assert.match(bad.error, /^line 3: agent harness must be one of/);
  assert.equal(checkTeamText(cfg, "other", TEXT).ok, false, "a name that differs from the digraph is refused");
});

test("saveTeamText and listPatterns agree on a team the editor saved", async () => {
  const { env, cfg, root } = setup();
  const saved = await saveTeamText(cfg, "pipe", TEXT, env, MODELS);
  assert.equal(saved.source, "project");
  assert.equal(listPatterns(cfg, env).pipe.source, "project");
  assert.equal(teamTextOf(listPatterns(cfg, env).pipe), readFileSync(path.join(root, ".temmo", "teams", "pipe", "team.dot"), "utf8"));
});

test("a project pattern's editor text is its canonical DOT; a global or built-in one is read-only text", () => {
  const { cfg, env } = setup();
  const built = listPatterns(cfg, env)["fix-and-review"];
  assert.equal(built.source, "built-in");
  assert.match(teamTextOf(built), /^digraph "fix-and-review" \{/m);
  assert.equal(built.editable, undefined);
});

test("a team.dot symlink to a file outside the repo is not listed and its text is not read", () => {
  const { env, cfg, root } = setup();
  const secret = path.join(path.dirname(root), "secret-key.txt");
  writeFileSync(secret, "PRIVATE KEY MATERIAL\n");
  mkdirSync(path.join(root, ".temmo", "teams", "linked"), { recursive: true });
  symlinkSync(secret, path.join(root, ".temmo", "teams", "linked", "team.dot"));
  assert.equal(listPatterns(cfg, env).linked, undefined);
  assert.equal(teamTextOf({ name: "linked", file: path.join(root, ".temmo", "teams", "linked", "team.dot"), source: "project" }), "");
});

test("the shipped templates list fix-and-review with its DOT text", () => {
  const templates = teamTemplates();
  assert.deepEqual(templates.map((item) => item.name), ["antimemetics", "blitz", "docs", "factory", "feature", "fix-and-review", "product", "release", "review", "review-swarm", "scout", "ux"]);
  assert.match(templates.find((item) => item.name === "fix-and-review").text, /digraph "fix-and-review"/);
});

test("renameTeam rewrites the digraph name and keeps the rest of the text", () => {
  assert.equal(renameTeam('// note\ndigraph "old" {\n  a [agent="claude"];\n}', "new-one"), '// note\ndigraph "new-one" {\n  a [agent="claude"];\n}');
  assert.equal(renameTeam("digraph plain {}", "x"), 'digraph "x" {}');
  assert.equal(renameTeam("digraph keep {}", ""), "digraph keep {}");
});

test("sourceLine returns the line a parse error names", () => {
  assert.equal(sourceLine("a\nb\nc", 2), "b");
  assert.equal(sourceLine("a\nb", 0), "");
  assert.equal(sourceLine("a", 9), "");
});

test("a new team with an existing name is refused and the file is untouched", async () => {
  const { env, cfg, root } = setup();
  await saveTeamText(cfg, "pipe", TEXT, env, MODELS, { create: true });
  const file = path.join(root, ".temmo", "teams", "pipe", "team.dot");
  const before = readFileSync(file, "utf8");
  await assert.rejects(saveTeamText(cfg, "pipe", TEXT.replace('"A."', '"Changed."'), env, MODELS, { create: true }), /already exists/);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("an edit save keeps the operator's comments and removes the JSON pattern it replaces", async () => {
  const { env, cfg, root } = setup();
  await createPattern(cfg, { name: "pipe", roles: [{ id: "a", responsibility: "A.", harness: "claude" }, { id: "b", responsibility: "B.", harness: "codex" }], handoffs: [{ from: "a", to: "b", on: "go", required: true }, { from: "b", to: "done", on: "finish", required: true }] }, env, MODELS);
  const text = `// hand-written note\n${TEXT}`;
  await saveTeamText(cfg, "pipe", text, env, MODELS);
  assert.equal(readFileSync(path.join(root, ".temmo", "teams", "pipe", "team.dot"), "utf8"), text);
  const projects = JSON.parse(readFileSync(path.join(env.HOME, ".config", "temmo", "projects.json"), "utf8"));
  assert.equal(projects[0].patterns?.pipe, undefined, "the JSON entry is gone");
});

test("a team save whose team file stays locked fails busy within a second and releases projects.json", async () => {
  const { env, cfg, root } = setup();
  const file = teamFilePath(projectTeamsDir(root), "pipe");
  mkdirSync(`${file}.lock`, { recursive: true });
  const started = Date.now();
  await assert.rejects(saveTeamText(cfg, "pipe", TEXT, env, MODELS), /busy/);
  assert.ok(Date.now() - started < scaled(1000), `waited ${Date.now() - started} ms`);
  assert.equal(existsSync(path.join(env.XDG_CONFIG_HOME, "temmo", "projects.json.lock")), false, "the projects.json lock is released");
  rmSync(`${file}.lock`, { recursive: true, force: true });
});

test("two concurrent creates of one team name: one saves, the other says it exists", async (t) => {
  const { env } = setup();
  const base = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "lib")).href;
  // Two processes run every trial: each says it is ready for one, then both start it at the same moment.
  const racer = () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
    const { createInterface } = await import("node:readline");
    const { loadConfig } = await import(${JSON.stringify(`${base}/config.ts`)});
    const { saveTeamText } = await import(${JSON.stringify(`${base}/catalog/patterns.ts`)});
    const env = ${JSON.stringify(env)};
    const cfg = loadConfig(env);
    console.log("ready");
    for await (const line of createInterface({ input: process.stdin })) {
      const { name, startAt } = JSON.parse(line);
      const text = ${JSON.stringify(TEXT)}.replaceAll("pipe", name);
      while (Date.now() < startAt);
      try { await saveTeamText(cfg, name, text, env, ${JSON.stringify(MODELS)}, { create: true }); console.log("saved"); }
      catch (error) { console.log(error.message.replaceAll("\\n", " ")); }
    }
  `], { stdio: ["pipe", "pipe", "inherit"] });
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    return { next: async () => (await lines.next()).value, save: (trial) => child.stdin.write(`${JSON.stringify(trial)}\n`) };
  };
  const racers = [racer(), racer()];
  for (const r of racers) assert.equal(await r.next(), "ready");
  for (let trial = 0; trial < 12; trial += 1) {
    const name = `race${trial}`;
    const startAt = Date.now() + 20;
    for (const r of racers) r.save({ name, startAt });
    const [a, b] = await Promise.all(racers.map((r) => r.next()));
    assert.equal([a, b].filter((line) => line === "saved").length, 1, `trial ${trial}: ${a} | ${b}`);
    assert.match([a, b].find((line) => line !== "saved"), /already exists/);
  }
});
