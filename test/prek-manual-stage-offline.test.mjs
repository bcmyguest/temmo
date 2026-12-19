import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// harness verify runs `prek run --hook-stage manual`. A hook from a remote repo in that stage makes prek build the
// hook's language first (pre-commit-hooks is python, so a download of python-build-standalone), which a builder
// sandbox cannot do. The manual stage holds only prek builtin hooks and local system hooks.
const config = { repos: repos(readFileSync(new URL("../.pre-commit-config.yaml", import.meta.url), "utf8")) };

// The repos list of .pre-commit-config.yaml, read by its indentation (yaml is not a dependency of this repo).
function repos(text) {
  const out = [];
  let hook;
  for (const line of text.split("\n")) {
    let m;
    if ((m = line.match(/^ {2}- repo: (\S+)/))) out.push({ repo: m[1], hooks: [] });
    else if ((m = line.match(/^ {6}- id: (\S+)/))) out.at(-1).hooks.push((hook = { id: m[1] }));
    else if ((m = line.match(/^ {8}language: (\S+)/))) hook.language = m[1];
    else if ((m = line.match(/^ {8}stages: \[(.*)\]/))) hook.stages = m[1].split(",").map((s) => s.trim());
  }
  return out;
}

function inManualStage(hook) {
  return !hook.stages || hook.stages.includes("manual");
}

test("every hook the manual stage can run needs no language install", () => {
  const offenders = [];
  for (const repo of config.repos) {
    for (const hook of repo.hooks) {
      if (repo.repo === "builtin") continue;
      if (repo.repo === "local" && hook.language === "system") continue;
      if (inManualStage(hook)) offenders.push(`${repo.repo} ${hook.id}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the whitespace and file checks are prek builtins, so they still run in the manual stage", () => {
  const builtin = config.repos.find((r) => r.repo === "builtin");
  assert.ok(builtin, "no builtin repo in .pre-commit-config.yaml");
  const ids = builtin.hooks.map((h) => h.id);
  for (const id of ["trailing-whitespace", "end-of-file-fixer", "check-added-large-files", "check-json", "check-yaml"]) assert.ok(ids.includes(id), id);
});
