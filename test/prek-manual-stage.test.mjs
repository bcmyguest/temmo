// The recorded verify runs `prek run --hook-stage manual` (harness-core/verify.mjs). Only the declared checks may run
// there: a hook from a remote repo can declare the manual stage in its own manifest (pre-commit-hooks v6 does for
// trailing-whitespace, end-of-file-fixer and check-added-large-files), and its python env needs a download, so the
// verify fails on a host without network. Each remote hook therefore pins its stages here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const config = parse(readFileSync(new URL("../.pre-commit-config.yaml", import.meta.url), "utf8"));

test("every remote hook pins stages that leave out manual", () => {
  const loose = [];
  for (const repo of config.repos) {
    if (repo.repo === "local") continue;
    for (const hook of repo.hooks) if (!Array.isArray(hook.stages) || hook.stages.includes("manual")) loose.push(hook.id);
  }
  assert.deepEqual(loose, []);
});

test("the manual stage runs only local system hooks", () => {
  const manual = config.repos.flatMap((repo) => repo.hooks.filter((hook) => hook.stages?.includes("manual")).map((hook) => ({ repo: repo.repo, ...hook })));
  assert.deepEqual(manual.map((hook) => hook.id), ["verify-lint", "verify-typecheck", "verify-test"]);
  for (const hook of manual) assert.deepEqual([hook.repo, hook.language], ["local", "system"], hook.id);
});
