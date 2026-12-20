/** cursorBinary prefers Grok Build; the real Cursor CLI is the fallback, never mistaken for it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cursorBinary } from "../lib/harness.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
import { treeOf } from "../runner/adapters/cursor.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const bin = (dir, name) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), "#!/bin/sh\n", { mode: 0o755 }); };

/** A home holding Cursor version trees: <home>/.local/share/cursor-agent/versions/<v>/{cursor-agent|agent,node}. */
function homeWithTrees(t, ...versions) {
  const home = tempDir(t, "temmo-cursor-home-");
  const trees = {};
  for (const v of versions) {
    const dir = join(home, ".local", "share", "cursor-agent", "versions", v);
    bin(dir, "cursor-agent");
    bin(dir, "node");
    trees[v] = dir;
  }
  return { home, trees };
}

/** A directory of Grok Build lookalikes: one standalone binary symlinked under both launcher names. */
function grokLookalikes(t) {
  const dir = tempDir(t, "temmo-grok-bin-");
  bin(dir, "agent-host-2.0.6-linux-x86_64");
  for (const name of ["agent", "cursor-agent", "grok"]) symlinkSync(join(dir, "agent-host-2.0.6-linux-x86_64"), join(dir, name));
  return dir;
}

test("Grok Build on PATH wins over the Cursor version tree", (t) => {
  const { home, trees } = homeWithTrees(t, "2026.11.30-aaa");
  const grok = grokLookalikes(t);
  assert.equal(cursorBinary(grok, home), "grok", "the Grok launcher name is what the harness runs");
  // The Cursor version tree is still found when Grok is not on PATH at all.
  const tree = join(trees["2026.11.30-aaa"], "cursor-agent");
  assert.equal(cursorBinary("", home), tree, "the version tree binary is picked by absolute path");
  assert.equal(treeOf(tree, ""), trees["2026.11.30-aaa"], "the picked binary resolves to its upload tree");
});

test("the newest version tree wins when Grok is not installed", (t) => {
  const { home, trees } = homeWithTrees(t, "2026.11.30-aaa", "2026.12.01-bbb");
  assert.equal(cursorBinary("", home), join(trees["2026.12.01-bbb"], "cursor-agent"), "with no Grok on PATH the newest tree wins");
  assert.equal(cursorBinary(grokLookalikes(t), home), "grok", "Grok on PATH still wins");
});

test("a symlink into a version tree on PATH is the CLI and keeps its bare name", (t) => {
  const { home, trees } = homeWithTrees(t, "2026.12.01-bbb");
  const dir = tempDir(t, "temmo-launcher-");
  symlinkSync(join(trees["2026.12.01-bbb"], "cursor-agent"), join(dir, "agent"));
  assert.equal(cursorBinary(dir, home), "agent");
});

test("a plain wrapper on PATH still counts, and nothing installed names the first binary", (t) => {
  const { home } = homeWithTrees(t);
  const dir = tempDir(t, "temmo-wrapper-");
  bin(dir, "cursor-agent");
  assert.equal(cursorBinary(dir, home), "cursor-agent");
  assert.equal(cursorBinary("", home), "grok", "no CLI anywhere falls back to the first launcher name, now Grok's");
});

test("findExecutable takes an absolute name as itself", (t) => {
  const dir = tempDir(t, "temmo-abs-");
  bin(dir, "cursor-agent");
  assert.equal(findExecutable(join(dir, "cursor-agent"), ""), join(dir, "cursor-agent"));
  assert.equal(findExecutable(join(dir, "missing"), ""), "");
});
