// Project display names never carry combining marks or the blanks they leave (#558 review): stacked marks clean to
// the letters they sat on, a name left with nothing falls back to the id, and the cap counts the letters that show.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PROJECT_NAME_MAX, cleanProjectName, projectInfo, projectNames, setProjectName } from "../web/server/project-info.ts";
import { tempDir } from "./helpers/tmp.mjs";

// "e" carrying a stack of four combining marks: acute, grave, acute again, then a ring below.
const STACKED = "e\u0301\u0300\u0301\u0321";
// Combining marks with no base letter to attach to; they render blank.
const ONLY_MARKS = "\u0301\u0300\u0302\u0308";
const MARK = /\p{M}/u;

function scratchEnv(t) {
  const home = tempDir(t, "temmo-project-name-marks-");
  return { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
}

test("stacked combining marks clean away and leave the letters they sat on", () => {
  assert.equal(cleanProjectName("cafe\u0301\u0300\u0301\u0321x"), "cafex");
  assert.equal(cleanProjectName(STACKED + " project"), "e project");
  assert.equal(cleanProjectName("Team \u0301 night"), "Team night", "no blank gap where the mark was");
  for (const name of ["cafe\u0301\u0300\u0301\u0321x", STACKED + " project", "Team \u0301 night"]) {
    assert.ok(!MARK.test(cleanProjectName(name)), name);
  }
});

test("a name of only marks or blanks shows nothing and falls back to the id", async t => {
  assert.equal(cleanProjectName(ONLY_MARKS), "");
  assert.equal(cleanProjectName(" \u200B\u0301\uFEFF "), "");
  const env = scratchEnv(t);
  assert.equal(setProjectName(env, "alpha", ONLY_MARKS), "");
  assert.equal(projectNames(env).size, 0);
  assert.equal((await projectInfo("alpha", "", env)).name, "");
});

test("a name saved before the fix cleans when it is read back", t => {
  const env = scratchEnv(t);
  mkdirSync(env.TEMMO_STATE_DIR, { recursive: true });
  writeFileSync(join(env.TEMMO_STATE_DIR, "project-names.json"), JSON.stringify({ alpha: "Team \u0301 night", beta: ONLY_MARKS }));
  assert.deepEqual([...projectNames(env)], [["alpha", "Team night"]]);
});

test("the cap counts the letters that show, not the marks stacked on them", () => {
  assert.equal(cleanProjectName(("a\u0301").repeat(PROJECT_NAME_MAX + 10)), "a".repeat(PROJECT_NAME_MAX));
  assert.equal(cleanProjectName("caf\u00E9"), "caf\u00E9", "a precomposed letter is one character and stays");
});
