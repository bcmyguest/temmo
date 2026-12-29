// A project name keeps the marks its script needs and loses stacks, loose marks and blank letters (#558 review).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PROJECT_NAME_MAX, cleanProjectName, projectInfo, projectNames, setProjectName } from "../web/server/project-info.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Combining marks with no base letter to attach to; they render blank.
const ONLY_MARKS = "\u0301\u0300\u0302\u0308";

function scratchEnv(t) {
  const home = tempDir(t, "temmo-project-name-marks-");
  return { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
}

test("a stack of accents keeps two, and a mark with no letter goes", () => {
  const cleaned = cleanProjectName("Z" + "\u0301\u0300\u0321".repeat(20) + "algo");
  assert.ok(cleaned.startsWith("\u0179") && cleaned.endsWith("algo"), cleaned);
  assert.ok((cleaned.match(/\p{M}/gu) ?? []).length <= 2, cleaned);
  assert.equal(cleanProjectName("Team \u0301 night"), "Team night", "no blank gap where the mark was");
});

test("names in scripts that need marks stay whole", () => {
  for (const name of ["हिन्दी प्रोजेक्ट", "โปรเจกต์ที่ดี", "שָׁלוֹם", "ကြွေး", "Việt Nam", "❤️ app"]) assert.equal(cleanProjectName(name), name.normalize("NFC"), name);
  assert.equal(cleanProjectName("cafe\u0301"), "caf\u00E9", "an accent joins its letter");
});

test("letters that draw nothing do not make a name", () => {
  for (const blank of ["\u3164", "\u115F\u1160", "\uFFA0", "\u2800"]) assert.equal(cleanProjectName(`${blank} ${blank}`), "");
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

test("an accented letter counts once toward the cap", () => {
  assert.equal(cleanProjectName("a\u0301".repeat(PROJECT_NAME_MAX + 10)), "\u00E1".repeat(PROJECT_NAME_MAX));
});
