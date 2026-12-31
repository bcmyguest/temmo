// GitHub for a browser test: a gh that opens pull request 21, a bare repository as origin, and a thread store that keeps what it is told.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./tmp.mjs";

export const PR = "https://github.com/o/r/pull/21";

/** A gh first on PATH that has no open PR and creates number 21; while the file "slow" exists it does not answer, and the file "refuse" is its error. */
export function fakeGitHub(t) {
  const dir = tempDir(t, "temmo-keep-gh-");
  const at = name => join(dir, name);
  writeFileSync(at("gh"), `#!/bin/sh
echo "$*" >> '${at("calls")}'
while [ -e '${at("slow")}' ]; do sleep 0.05; done
if [ -e '${at("refuse")}' ]; then cat '${at("refuse")}' >&2; exit 1; fi
case "$2" in list) echo '[]';; create) echo '${PR}';; esac
`, { mode: 0o755 });
  const before = ["PATH", "GIT_CONFIG_GLOBAL"].map(key => [key, process.env[key]]);
  process.env.PATH = dir + ":" + process.env.PATH;
  // The machine's own git hooks must not judge a push to a folder.
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  t.after(() => { for (const [key, value] of before) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  return { at, calls: () => (existsSync(at("calls")) ? readFileSync(at("calls"), "utf8") : "") };
}

/** Wraps the fixture's thread client, whose own update and attachPr change nothing. */
export const storeOf = client => ({
  ...client,
  update: async (id, fields) => Object.assign(await client.get(id), fields),
  attachPr: async (id, pr) => { const thread = await client.get(id); thread.prs = [...thread.prs ?? [], { id: 1, ...pr }]; return thread; },
});

export function addOrigin(t, root) {
  const origin = join(tempDir(t, "temmo-keep-origin-"), "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  execFileSync("git", ["remote", "add", "origin", origin], { cwd: root });
  return origin;
}
