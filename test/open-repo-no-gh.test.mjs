// Open a repo without GitHub's command: the local repos still list, and the answer names what is missing.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { execRun } from "../lib/land.ts";
import { repoChoices } from "../lib/open-repo.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("without gh the local repos still list and githubError says gh is not installed", async t => {
  const home = tempDir(t, "temmo-open-repo-no-gh-");
  mkdirSync(join(home, "notes", ".git"), { recursive: true });
  const env = { PATH: join(home, "empty"), HOME: home, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
  // git is the fake here; gh takes the real spawn path, which rejects with ENOENT.
  const run = async (file, argv, options) => file === "git" ? { status: 0, stdout: "", stderr: "" } : execRun(file, argv, options);
  const choices = await repoChoices({ env, run });
  assert.deepEqual([choices.local.map(item => item.root), choices.github, choices.githubError], [[join(home, "notes")], [], "gh is not installed"]);
});
