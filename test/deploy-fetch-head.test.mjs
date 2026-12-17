// Deploy fast-forwards to origin/main without FETCH_HEAD, which other fetches in the host checkout rewrite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deployHost } from "../lib/land.ts";
import { tempDir } from "./helpers/tmp.mjs";

const git = (cwd, ...argv) => execFileSync("git", argv, { cwd, encoding: "utf8", env: process.env }).trim();

test("deploy moves the host checkout to origin/main even when FETCH_HEAD cannot be written", async (t) => {
  const dir = tempDir(t, "temmo-deploy-fetch-head-");
  const origin = join(dir, "origin.git");
  const host = join(dir, "host");
  const other = join(dir, "other");
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(dir, "clone", "--quiet", origin, other);
  writeFileSync(join(other, "a.txt"), "1\n");
  git(other, "add", "a.txt");
  git(other, "commit", "--quiet", "-m", "one");
  git(other, "push", "--quiet", "origin", "main");
  git(dir, "clone", "--quiet", origin, host);
  writeFileSync(join(other, "a.txt"), "2\n");
  git(other, "commit", "--quiet", "-am", "two");
  git(other, "push", "--quiet", "origin", "main");
  const next = git(other, "rev-parse", "HEAD");
  // A directory where FETCH_HEAD goes: git pull fails here, as it does when another fetch rewrites the file mid-pull.
  rmSync(join(host, ".git", "FETCH_HEAD"), { force: true });
  mkdirSync(join(host, ".git", "FETCH_HEAD"));
  assert.throws(() => execFileSync("git", ["pull", "--ff-only"], { cwd: host, stdio: "pipe", env: process.env }));

  const result = await deployHost({ hostCheckout: host, npm: ["true"] });
  assert.equal(result.status, "deployed", result.line);
  assert.equal(git(host, "rev-parse", "HEAD"), next);
});
