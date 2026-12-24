// The published package must ask npm for the versions package-lock.json was tested with.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { pinDependencies } from "../tools/build-package.mjs";

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

test("the published package names every dependency at its locked version", () => {
  const pkg = read("package.json");
  const lock = read("package-lock.json");
  const { dependencies, ...rest } = pinDependencies(pkg, lock);
  assert.deepEqual(Object.keys(dependencies), Object.keys(pkg.dependencies));
  for (const [name, spec] of Object.entries(dependencies)) {
    assert.match(spec, /^(npm:.+@)?\d+\.\d+\.\d+(-[\w.]+)?$/, `${name} is exact`);
    assert.ok(spec.endsWith(lock.packages[`node_modules/${name}`].version), name);
  }
  assert.match(dependencies["zod-v3"], /^npm:zod@3\./, "an alias keeps its target");
  const { dependencies: _, ...source } = pkg;
  assert.deepEqual(rest, source, "nothing else changes");
});

test("a dependency the lock does not hold stops the build", () => {
  assert.throws(() => pinDependencies({ dependencies: { a: "^1.0.0" } }, { packages: {} }), /package-lock\.json has no a/);
});
