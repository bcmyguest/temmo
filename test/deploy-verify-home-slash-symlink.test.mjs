// A failed UI verify still shortens the home folder when HOME ends in a slash or is a symlink.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { verifyFailure } from "../lib/deploy-verify.ts";
import { tempDir } from "./helpers/tmp.mjs";

const failed = (home, file) =>
  verifyFailure({ status: 1, stdout: "", stderr: `Error: ENOENT: no such file or directory, open '${file}'\n    at open (node:fs:1:1)\n` }, [], home);

test("a HOME that ends in a slash still shortens, and a longer name is left alone", (t) => {
  const root = tempDir(t, "deploy-verify-home-slash-");
  mkdirSync(join(root, ".config"), { recursive: true });
  const home = `${root}/`;
  assert.equal(failed(home, join(root, ".config", "x")), "UI verify exited 1: Error: ENOENT: no such file or directory, open '~/.config/x'");
  assert.equal(failed(home, root), "UI verify exited 1: Error: ENOENT: no such file or directory, open '~'");
  assert.equal(failed(home, `${root}2/x`), `UI verify exited 1: Error: ENOENT: no such file or directory, open '${root}2/x'`);
});

test("a HOME that is a symlink shortens both the link and the folder it points at", (t) => {
  const real = tempDir(t, "deploy-verify-home-real-");
  const parent = tempDir(t, "deploy-verify-home-link-");
  mkdirSync(join(real, ".config"), { recursive: true });
  const link = join(parent, "home");
  symlinkSync(real, link);
  assert.equal(failed(link, join(link, ".config", "x")), "UI verify exited 1: Error: ENOENT: no such file or directory, open '~/.config/x'");
  assert.equal(failed(link, join(real, ".config", "x")), "UI verify exited 1: Error: ENOENT: no such file or directory, open '~/.config/x'");
  assert.equal(failed(link, `${real}2/x`), `UI verify exited 1: Error: ENOENT: no such file or directory, open '${real}2/x'`);
  assert.equal(failed(link, `${parent}2/x`), `UI verify exited 1: Error: ENOENT: no such file or directory, open '${parent}2/x'`);
});
