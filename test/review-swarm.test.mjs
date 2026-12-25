import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { BUILT_IN_PATTERNS } from "../lib/catalog/patterns.ts";
import { loadConfig } from "../lib/config.ts";
import { advanceRun, runStatus, startRun } from "../lib/pattern-runs.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const templates = new URL("../lib/team-templates/", import.meta.url);
const swarm = BUILT_IN_PATTERNS["review-swarm"];
const role = (id) => swarm.roles.find((item) => item.id === id);

/** A started run, and an advance that records each brief delivered to an already running role. */
async function swarmRun(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-review-swarm-");
  startInFolder(home);
  const root = path.join(home, "repo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude", TEMMO_PROJECT: "demo" }), HOME: home };
  const cfg = loadConfig(env);
  let sessions = 0;
  const start = async (_cfg, options) => ({ status: "started", session: `${options.harness}#${(++sessions).toString(16).padStart(16, "0")}`, detail: "ok" });
  let time = 1_000_000;
  const now = () => (time += 60_000);
  const { id } = await startRun(cfg, "review-swarm", "review branch x", env, { start, models: { claude: ["claude-opus-5-6", "claude-opus-5-5"] }, now });
  const briefs = [];
  const notify = async (_address, brief) => { briefs.push(brief); };
  const send = (from, index, event, note = "") => advanceRun(cfg, id, event, { caller: runStatus(cfg, id).instances[from][index], note, env, start, now, notify });
  const review = async () => { for (const index of [0, 1, 2]) await send("checker", index, "reviewed", `BUG${index + 1}`); };
  return { send, review, briefs, status: () => runStatus(cfg, id) };
}

test("each round waits for all three checkers, and the fourth fix suspends the run", async (t) => {
  const { send, review, status } = await swarmRun(t);
  await send("lead", 0, "scope");
  for (let round = 0; round < 3; round += 1) {
    await send("checker", 0, "reviewed");
    await send("checker", 1, "reviewed");
    assert.ok(!status().live.some((item) => item.role === "lead"), "the lead waits for the third report");
    await send("checker", 2, "reviewed");
    assert.deepEqual(status().live, [{ role: "lead", index: 0 }]);
    await send("lead", 0, "fix");
    await send("fixer", 0, "fixed");
  }
  await review();
  await send("lead", 0, "fix");
  assert.equal(status().status, "suspended");
});

test("a clean first round finishes the run without a fix", async (t) => {
  const { send, review, status } = await swarmRun(t);
  await send("lead", 0, "scope");
  await review();
  await send("lead", 0, "clean");
  assert.equal(status().status, "done");
});

test("the lead's brief carries one checker's note, so its prompt sends it to all three report files", async (t) => {
  const { send, review, briefs } = await swarmRun(t);
  await send("lead", 0, "scope");
  await review();
  const brief = briefs.at(-1);
  assert.match(brief, /BUG3/);
  assert.doesNotMatch(brief, /BUG1|BUG2/);
  assert.match(brief, /your note is only the last checker's.*<head>-<instance>\.md\. Read all three/);
  assert.match(role("checker").responsibility, /Write the full report to D\/<head>-<instance>\.md/);
});

test("the checkers' skill exists and is linked for Claude and the other harnesses", () => {
  assert.equal(role("checker").skill, "review");
  for (const dir of ["skills", ".claude/skills", ".agents/skills"]) {
    assert.match(readFileSync(new URL(`../${dir}/review/SKILL.md`, import.meta.url), "utf8"), /^---\nname: review\n/);
  }
});

test("review-swarm is opt-in: no role can approve a merge and no other template calls it", () => {
  assert.equal(role("reviewer"), undefined);
  for (const name of readdirSync(templates)) {
    if (name === "review-swarm") continue;
    assert.doesNotMatch(readFileSync(new URL(`${name}/team.dot`, templates), "utf8"), /review-swarm/);
  }
});
