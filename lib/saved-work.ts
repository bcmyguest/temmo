// A sandboxed session's work saved on the host at each turn's end: its commits and its loose edits as one commit under
// refs/temmo/saved/<label>. The sandbox side uses a scratch index, so the agent's index, branch and files stay as they
// are; the host side writes only that ref. docs/threads.md "Saved work".
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { downloadTree, execArgv, OUT, runTool, TOOLS, WORK } from "./sandbox.ts";
import type { Env, Run } from "./sandbox.ts";

const SAVED_NS = "refs/temmo/saved";
const SAVE_MESSAGE = "chore(openshell): uncommitted work saved from a sandboxed session";
const SAVE_TIMEOUT_MS = 30_000;
const GIT_OUTPUT_MAX = 16 * 1024 * 1024;
const NAMES_LISTED = 10;
const SHA = /^[0-9a-f]{40,64}$/;

/** What the host holds of a session's work: the ref's sha, commits not on origin, uncommitted files, and when. */
export type SavedWork = { ref: string; sha: string; base: string; commits: number; files: number; names: string[]; at: number };
/** The last save that failed, kept beside the last good one. */
export type SaveFailure = { at: number; reason: string };

export const savedRef = (label: string): string => `${SAVED_NS}/${label}`;

// Prints HEAD, the snapshot's sha and its loose paths, and packs what the host lacks. New objects and the index live in a
// scratch folder, so nothing in the clone's .git changes. The commit carries HEAD's date: unchanged work keeps its sha.
// One line: OpenShell may refuse an argument with a line break.
const SNAPSHOT = [
  'export GIT_EXEC_PATH="$1" LD_LIBRARY_PATH="$2"; g="$3" r="$4" d="$5" host="$7" last="$8"; set -e',
  'rm -rf "$d"; mkdir -p "$d/objects" "$d/out"; printf "%b" "$6" > "$d/exclude"; cd "$r"',
  'h=$("$g" rev-parse --verify HEAD); i=$("$g" rev-parse --git-path index); o=$("$g" rev-parse --git-path objects)',
  'if [ -f "$i" ]; then cp "$i" "$d/index"; fi',
  'export GIT_INDEX_FILE="$d/index" GIT_OBJECT_DIRECTORY="$d/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$(cd "$o" && pwd)"',
  '"$g" -c core.excludesFile="$d/exclude" add -A >&2; t=$("$g" write-tree); s="$h"; ht=$("$g" rev-parse "$h^{tree}")',
  'export GIT_AUTHOR_NAME=temmo GIT_AUTHOR_EMAIL=temmo@localhost GIT_COMMITTER_NAME=temmo GIT_COMMITTER_EMAIL=temmo@localhost',
  'GIT_AUTHOR_DATE=$("$g" show -s --format=%cI "$h"); GIT_COMMITTER_DATE="$GIT_AUTHOR_DATE"; export GIT_AUTHOR_DATE GIT_COMMITTER_DATE',
  'if [ "$t" != "$ht" ]; then s=$("$g" commit-tree "$t" -p "$h" -m "$9"); fi',
  'echo "$s" > "$d/revs"',
  'for k in "$host" "$last"; do if [ -n "$k" ] && "$g" cat-file -e "$k^{commit}" 2>/dev/null; then echo "^$k" >> "$d/revs"; fi; done',
  'if [ "$s" != "$host" ] && [ "$s" != "$last" ]; then "$g" pack-objects --revs --stdout -q < "$d/revs" > "$d/out/save.pack"; fi',
  'echo "$h"; echo "$s"; "$g" diff-tree -r --name-only "$h" "$s"',
].join("; ");

type SaveArgs = { openshell: string; env: Env; sandbox: string; cwd: string; label: string; timeoutMs?: number; now?: () => number };

// Text as printf %b reads it back, on one line.
const escaped = (text: string) => text.replaceAll("\\", "\\\\").replaceAll("\n", "\\n");

const why = (out: Run) => out.stderr.trim().split("\n").at(-1) || `exit ${out.code}`;

function git(cwd: string, args: string[], env: Env, input?: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["-C", cwd, ...args], { env, timeout: SAVE_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_MAX }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${stderr.trim().split("\n").at(-1) || error.message}`));
      else resolve(stdout.trim());
    });
    // A git that exits early closes its stdin; the callback reports why.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

// The host's global ignore rules: the copy a close makes goes through host git, which applies them.
async function hostExcludes(cwd: string, env: Env): Promise<string> {
  const home = env.HOME || homedir();
  const named = await git(cwd, ["config", "--path", "core.excludesFile"], env).catch(() => "");
  try { return readFileSync(named || join(env.XDG_CONFIG_HOME || join(home, ".config"), "git", "ignore"), "utf8"); } catch { return ""; }
}

// Where the worktree's branch was created: its oldest reflog entry, else its HEAD.
async function branchStart(cwd: string, env: Env): Promise<string> {
  const branch = await git(cwd, ["symbolic-ref", "-q", "HEAD"], env).catch(() => "");
  const log = branch ? await git(cwd, ["reflog", "show", "--format=%H", branch], env).catch(() => "") : "";
  return log.split("\n").at(-1) || git(cwd, ["rev-parse", "HEAD"], env);
}

/** Saves the sandbox clone's commits and loose edits under the session's saved ref; null for a folder without git. */
export async function saveWork({ openshell, env, sandbox, cwd, label, timeoutMs = SAVE_TIMEOUT_MS, now = Date.now }: SaveArgs): Promise<SavedWork | null> {
  if (!existsSync(join(cwd, ".git"))) return null;
  const run = async (script: string, ...args: string[]) => {
    const command = ["sh", "-c", script, "sh", `${TOOLS}/git-core`, `${TOOLS}/lib`, `${TOOLS}/bin/git`, `${WORK}/${basename(cwd)}`, ...args];
    const out = await runTool(openshell, execArgv({ openshell, sandbox, command }).slice(1), { env, timeoutMs });
    if (out.code !== 0) throw new Error(`sandbox ${sandbox}: ${why(out)}`);
    return out.stdout.trim().split("\n");
  };
  const remote = `${OUT}/saved-${label}`;
  const ref = savedRef(label);
  const host = await git(cwd, ["rev-parse", "HEAD"], env);
  const last = await git(cwd, ["rev-parse", "--verify", "-q", ref], env).catch(() => "");
  const incoming = mkdtempSync(join(tmpdir(), "temmo-saved-work-"));
  let head = "", sha = "", loose: string[] = [];
  try {
    [head, sha = "", ...loose] = await run(SNAPSHOT, remote, escaped(await hostExcludes(cwd, env)), host, last, SAVE_MESSAGE);
    if (!SHA.test(head) || !SHA.test(sha)) throw new Error(`sandbox ${sandbox}: the snapshot named no commit`);
    if (sha !== host && sha !== last) {
      await downloadTree({ openshell, env, sandbox, remote: `${remote}/out`, local: incoming, timeoutMs });
      await git(cwd, ["unpack-objects", "-q"], env, readFileSync(join(incoming, "save.pack")));
      // The pack comes from the sandbox: the ref moves only when every object it needs is here.
      await git(cwd, ["rev-list", "--objects", "--quiet", sha, "--not", host, ...(last ? [last] : [])], env);
    }
    await git(cwd, ["update-ref", ref, sha], env);
  } finally {
    rmSync(incoming, { recursive: true, force: true });
    await run('rm -rf "$5"', remote).catch(() => undefined);
  }
  const base = await branchStart(cwd, env);
  const commits = Number(await git(cwd, ["rev-list", "--count", head, "--not", base, "--remotes=origin"], env)) || 0;
  const names = loose.filter(Boolean);
  return { ref, sha, base, commits, files: names.length, names: names.slice(0, NAMES_LISTED), at: now() };
}

/** The commit a session's saved work is at: its saved ref, else its worktree's HEAD (loose false); null with neither. */
export async function hostSaved({ root, cwd, label, env }: { root: string; cwd: string; label: string; env: Env }): Promise<{ sha: string; loose: boolean } | null> {
  const sha = await git(root, ["rev-parse", "--verify", "-q", `${savedRef(label)}^{commit}`], env).catch(() => "");
  if (sha) return { sha, loose: true };
  const head = existsSync(join(cwd, ".git")) ? await git(cwd, ["rev-parse", "HEAD"], env).catch(() => "") : "";
  return head ? { sha: head, loose: false } : null;
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** "2 commits and 1 uncommitted file (a.ts)", or "" when there is nothing. */
export function savedSummary({ commits, files, names }: Pick<SavedWork, "commits" | "files" | "names">): string {
  const listed = names.length ? ` (${names.join(", ")}${files > names.length ? ", ..." : ""})` : "";
  return [commits ? count(commits, "commit") : "", files ? `${count(files, "uncommitted file")}${listed}` : ""].filter(Boolean).join(" and ");
}

/** The line a child's report carries: what was saved and how to read it, or what may be only in the sandbox. */
export function savedNote({ address, root, sandbox, saved, failure }: { address: string; root: string; sandbox: string; saved?: SavedWork | null; failure?: SaveFailure | null }): string {
  const what = saved ? savedSummary(saved) : "";
  const read = saved && what
    ? `Saved on the host: ${what}, at ${saved.ref}. Read it: git -C ${root} diff ${saved.base.slice(0, 12)} ${saved.ref}. Continue it in a new session: spawn_agent with continue ${address}.` : "";
  if (!failure) return read;
  return [`This turn's work was not saved (${failure.reason}); it may be only in sandbox ${sandbox}.`, read && `From an earlier turn: ${read}`].filter(Boolean).join(" ");
}
