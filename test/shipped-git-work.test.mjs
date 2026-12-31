// Git processes a page's state starts to learn what origin/main holds, between two changes and after one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { shippedTasks } from "../web/server/shipped.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("an unmoved main costs no git process, and a new commit on it keeps what had landed", t => {
  const root = tempDir(t, "main-tip-"), bin = tempDir(t, "main-tip-bin-"), log = join(bin, "log");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const git = (...args) => execFileSync(real, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = title => { git("-c", "user.name=Builder", "-c", "user.email=builder@example.test", "commit", "--allow-empty", "-m", title); return git("rev-parse", "HEAD"); };
  git("init", "-b", "main");
  const tip = commit("landed"), main = "refs/remotes/origin/main";
  git("update-ref", main, tip);
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  writeFileSync(log, "");
  const before = process.env.PATH;
  process.env.PATH = bin + delimiter + before;
  t.after(() => { process.env.PATH = before; });
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const tasks = { list: () => [{ id: "change", title: "Change", status: "done", review: { commit: tip, at: 1 } }] };
  const spawned = () => { const names = readFileSync(log, "utf8").split("\n").filter(Boolean); writeFileSync(log, ""); return names; };
  const shipped = () => { now += 10_000; return shippedTasks(tasks, "project", root).map(task => task.id); };
  assert.deepEqual([shipped(), spawned()], [["change"], ["merge-base"]]);
  assert.deepEqual([shipped(), spawned()], [["change"], []]);
  git("update-ref", main, commit("next"));
  assert.deepEqual([shipped(), spawned()], [["change"], ["merge-base"]], "one check that main only grew");
  git("pack-refs", "--all");
  assert.deepEqual([shipped(), spawned()], [["change"], []], "a packed ref is read from its file");
  git("update-ref", main, git("commit-tree", git("rev-parse", "HEAD^{tree}"), "-m", "rewritten"));
  assert.deepEqual(shipped(), [], "a rewritten main drops what it no longer holds");
});
