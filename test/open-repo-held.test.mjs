// The Open a repo sheet shows the repos GitHub last listed without asking it again.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoChoices } from "../lib/open-repo.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("a held answer asks GitHub nothing, and a failed listing keeps the last good one", async t => {
  const home = tempDir(t, "temmo-open-repo-held-");
  mkdirSync(join(home, "notes", ".git"), { recursive: true });
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
  delete env.TEMMO_CONFIG_DIR;
  let asked = 0, status = 0;
  const run = async file => {
    if (file !== "gh") return { status: 0, stdout: "", stderr: "" };
    asked += 1;
    return { status, stdout: status ? "" : JSON.stringify([{ nameWithOwner: "me/fresh", pushedAt: "" }]), stderr: "no network" };
  };
  const names = choices => [choices.github.map(item => item.repo), choices.local.map(item => item.root)];

  const first = await repoChoices({ env, run, held: true });
  assert.deepEqual([names(first), first.asOf, asked], [[[], [join(home, "notes")]], 0, 0]);
  const listed = await repoChoices({ env, run });
  assert.deepEqual([listed.asOf, asked], [undefined, 1]);
  status = 1;
  assert.equal((await repoChoices({ env, run })).githubError, "no network");
  const again = await repoChoices({ env, run, held: true });
  assert.deepEqual([names(again)[0], asked], [["me/fresh"], 2]);
  assert.ok(again.asOf > 0);
});
