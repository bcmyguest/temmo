// Danger (https://danger.systems/js/): spec-mapped code changes stay tied to their TLA+ specs (docs/verification.md#tying-code-to-specs).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { danger, fail, schedule, warn } from "danger";
import { checkMap, commitSubjects, MAP_PATH, reviewChange } from "./tools/tla-tie.mjs";

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
// danger local lists base...head, main's own commits too when the branch is behind, so subjects come from base..head.
// When git cannot list them (a commit missing from the CI checkout), danger's own commit list stands in.
const subjects = () => commitSubjects({
  base: danger.git.base,
  head: danger.git.head,
  log: (range) => execFileSync("git", ["log", "--no-merges", "--format=%s", range], { encoding: "utf8" }),
  fallback: (danger.github?.commits ?? []).map((commit) => commit.commit?.message?.split("\n")[0] ?? "").filter(Boolean),
});

async function run() {
  const map = JSON.parse(read(MAP_PATH) ?? '{"entries":[]}');
  // Review warnings stay warnings: a base missing from the checkout means no patch, and the review still runs.
  const patch = await danger.git.JSONPatchForFile(MAP_PATH).catch(() => null);
  const baseMap = patch ? patch.before ?? { entries: [] } : map;
  for (const problem of checkMap(map, read)) fail(`tla-tie: ${problem}`);
  const files = [...danger.git.modified_files, ...danger.git.created_files, ...danger.git.deleted_files];
  for (const warning of reviewChange({ map, baseMap, files, subjects: subjects() })) warn(`tla-tie: ${warning}`);
}

// Danger evaluates the dangerfile as a script and waits only for scheduled work, so top-level await does not apply.
// oxlint-disable-next-line unicorn/prefer-top-level-await
schedule(run());
