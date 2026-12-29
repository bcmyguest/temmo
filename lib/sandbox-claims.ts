// The claim ledger and the landing the runner's OpenShell session adapters share: one sandbox per harness and project,
// landed on the host worktree and deleted when its last claim drops. The landing half moved out of runner/adapters/cursor.mjs.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  commitUncommitted, DEPS, destroyOwnedSandboxes, downloadTree, execArgv, failedSandboxNote, oneLine, OUT, runTool, SYNC_TIMEOUT_MS, TOOLS, uploadFile, uploadTree, whenSandboxReady, WORK,
} from "./sandbox.ts";
import type { Env, Run } from "./sandbox.ts";
import { listProjects, stateDir } from "./config.ts";
import { isAllowedIgnored } from "./prune.ts";
import type { ClaimLedger } from "./claim-ledger.ts";
import { LandingDeferred, landInTurn, track, unlessStopping } from "./landing-queue.ts";
import type { Stopping } from "./landing-queue.ts";

export { createClaimLedger } from "./claim-ledger.ts";

export type Log = (line: string) => void;
/** Sends the operator a message. */
export type Tell = (text: string) => void | Promise<void>;
export type Exec = (name: string, command: string[]) => Promise<Run>;
/** How a landing prefixes its log lines and trails its commit of loose work. */
export type Landing = { label: string; trailer: string };

const GIT_TIMEOUT_MS = 120_000;
const LOOSE_WORK_COMMIT = "chore(openshell): uncommitted work from a sandboxed session";
// How long an open waits for a closing session's copy delete before it fails: the delete is the close's own checks
// plus an rm -rf, and the ledger's reservation lifts when it ends. A reservation outliving its delete is a stuck delete.
const WORK_FREE_WAIT_MS = 120_000;
const WORK_FREE_POLL_MS = 50;
// How many of the host's newest commits request_pr checks against the sandbox clone when it lacks the host's HEAD.
const HOST_ONLY_SCAN = 50;
// How many commits a keep reason names.
const MISSING_LISTED = 3;
// What openshell 0.1.9 answers for a command in a sandbox the gateway could not start.
const IN_ERROR = /phase: (error|failed)/i;

const real = (file: string) => { try { return file ? realpathSync(file) : ""; } catch { return ""; } };

// Runs git with a fixed argv; throws with its stderr on one line, minus git's hint: advice, on a non-zero exit.
async function git(cwd: string, args: string[], env: Env): Promise<string> {
  const out = await runTool("git", ["-C", cwd, ...args], { env, timeoutMs: GIT_TIMEOUT_MS });
  const why = (out.stderr || "").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("hint:")).join("; ");
  if (out.code !== 0) throw new Error(`git ${args[0]} failed: ${why || `exit ${out.code}`}`);
  return out.stdout;
}

/** Moves a clean, diverged host branch to `to` when each host commit `to` lacks is on origin or in `to`'s tree; returns the old HEAD, else "". */
async function followRewrite(cwd: string, to: string, env: Env): Promise<string> {
  const from = (await git(cwd, ["rev-parse", "HEAD"], env)).trim();
  if ((await runTool("git", ["-C", cwd, "merge-base", "--is-ancestor", from, to], { env, timeoutMs: GIT_TIMEOUT_MS })).code !== 1) return "";
  if ((await git(cwd, ["status", "--porcelain"], env)).trim()) return "";
  const unpushed = Number((await git(cwd, ["rev-list", "--count", from, "--not", to, "--remotes=origin"], env)).trim());
  // A three-way merge of the host into `to` that leaves `to`'s tree as it is: the host has nothing `to` lacks.
  const merged = unpushed ? (await git(cwd, ["merge-tree", "--write-tree", to, from], env).catch(() => "")).split("\n")[0] : "";
  if (unpushed && merged !== (await git(cwd, ["rev-parse", `${to}^{tree}`], env)).trim()) return "";
  await git(cwd, ["reset", "--quiet", "--keep", to], env);
  return from;
}

/** The host commits the sandbox head `to` lacks, newest first, as [sha, subject]. */
export async function hostOnlyCommits(cwd: string, to: string, env: Env): Promise<[string, string][]> {
  return shaSubjects(await git(cwd, ["log", "--format=%H%x09%s", "HEAD", "--not", to], env).catch(() => ""));
}

/** `git log --format=%H%x09%s` output as [sha, subject] pairs. */
function shaSubjects(out: string): [string, string][] {
  return out.split("\n").filter(Boolean).map((line) => {
    const [sha, ...subject] = line.split("\t");
    return [sha, subject.join("\t")];
  });
}

/** The refusal when the sandbox clone lacks host commits: each sha with its subject, and how to fix it. */
export function lacksHostCommits(commits: [string, string][]): string {
  const listed = commits.slice(0, 10).map(([sha, subject]) => `lacks host commit ${sha.slice(0, 12)} ${subject}`).join("; ");
  const more = commits.length > 10 ? ` (and ${commits.length - 10} more)` : "";
  return `${listed}${more}. Fix: rebase the sandbox onto origin/main, or have the operator push the commit`;
}

/**
 * Uploads a git work tree as a self-contained clone of its checked-out branch, so git works inside the sandbox:
 * a linked worktree's .git is a file pointing into the host repo, which the sandbox does not have (as lib/builder.ts).
 */
export async function uploadClone({ openshell, env, sandbox, cwd, remote }: {
  openshell: string; env: Env; sandbox: string; cwd: string; remote: string;
}): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-clone-"));
  const clone = join(dir, basename(cwd));
  try {
    const branch = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], env)).trim();
    await runTool("git", ["clone", "--quiet", "--no-hardlinks", ...(branch && branch !== "HEAD" ? ["--branch", branch] : []), cwd, clone], { env, timeoutMs: GIT_TIMEOUT_MS })
      .then((out) => { if (out.code !== 0) throw new Error(`git clone failed: ${(out.stderr || "").trim()}`); });
    await git(clone, ["remote", "remove", "origin"], env);
    for (const key of ["user.name", "user.email"]) {
      const value = (await runTool("git", ["-C", cwd, "config", key], { env })).stdout.trim();
      if (value) await git(clone, ["config", key, value], env);
    }
    const out = await runTool(openshell, ["sandbox", "upload", sandbox, `${clone}/`, `${remote.replace(/\/+$/, "")}/`, "--no-git-ignore"], { env, timeoutMs: SYNC_TIMEOUT_MS });
    if (out.code !== 0) throw new Error(`openshell sandbox upload failed: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Lands a sandbox clone's work on the host work tree the way builders do: loose changes become one commit, then the
// host fast-forwards to it, or follows a rewritten branch (followRewrite). A branch that moved on the host keeps the download and
// says where it is: under the state dir, not tmp, because the sandbox (and its copy) goes when the last claim drops and a
// reboot clears tmp. One copy per host HEAD and sandbox tree, so a landing that fails every run keeps one.
async function landClone({ openshell, env, sandbox, cwd, log, label, trailer, stopping }: {
  openshell: string; env: Env; sandbox: string; cwd: string; log: Log; label: string; trailer: string; stopping?: Stopping;
}): Promise<boolean> {
  const kept = join(stateDir(env), "sandbox-back");
  mkdirSync(kept, { recursive: true });
  const incoming = mkdtempSync(join(kept, `${basename(cwd)}-`));
  const back = join(incoming, basename(cwd));
  let keep = false;
  try {
    await downloadTree({ openshell, env, sandbox, remote: `${WORK}/${basename(cwd)}`, local: back });
    if (!existsSync(join(back, ".git"))) throw new Error("the downloaded workspace has no git repository");
    await commitUncommitted({ git: (repo, args) => git(repo, args, env), repo: back, message: LOOSE_WORK_COMMIT, trailer });
    // A count that fails (the host HEAD is not in the clone) is unknown, not zero: the ff-only merge below decides.
    const head = (await git(cwd, ["rev-parse", "HEAD"], env)).trim();
    const counted = await git(back, ["rev-list", "--count", "HEAD", "--not", head], env).catch(() => "");
    const ahead = counted.trim() === "" ? -1 : Number(counted.trim()) || 0;
    if (!ahead) return true;
    unlessStopping(stopping);
    await git(cwd, ["fetch", "--quiet", back, "HEAD"], env);
    const to = (await git(cwd, ["rev-parse", "FETCH_HEAD"], env)).trim();
    try {
      await git(cwd, ["merge", "--quiet", "--ff-only", to], env);
      log(`${label}: landed ${ahead > 0 ? `${ahead} commit(s)` : "the work"} from the sandbox on ${cwd}`);
    } catch (error) {
      const old = await followRewrite(cwd, to, env).catch(() => "");
      if (old) {
        log(`${label}: followed a rewritten branch on ${cwd}: ${old.slice(0, 12)} -> ${to.slice(0, 12)} from the sandbox`);
        return true;
      }
      const lacking = await hostOnlyCommits(cwd, to, env);
      const reason = lacking.length ? lacksHostCommits(lacking) : (error as Error).message;
      const tree = (await git(back, ["rev-parse", "HEAD^{tree}"], env)).trim();
      const copy = join(kept, `${basename(cwd)}-${head.slice(0, 12)}-${tree.slice(0, 12)}`);
      const again = existsSync(copy);
      if (!again) { renameSync(incoming, copy); keep = true; }
      log(`${label}: ${again ? "still " : ""}could not fast-forward ${cwd}; the sandbox work is kept in ${join(copy, basename(cwd))}: ${reason}`);
      return false;
    }
    return true;
  } finally {
    if (!keep) rmSync(incoming, { recursive: true, force: true });
  }
}

/**
 * Copies the sandbox worktree back to the host after a run or on close: commits for a git work tree, files otherwise; throws only LandingDeferred.
 * label prefixes the log lines and trailer ends the commit of loose work; both default to Cursor's.
 */
export async function syncSandboxBack({ openshell, env, sandbox, cwd, log = () => {}, label = "cursor", trailer = "Assisted-by: Cursor:cursor-agent", stopping }: {
  openshell: string; env: Env; sandbox: string; cwd: string; log?: Log; label?: string; trailer?: string; stopping?: Stopping;
}): Promise<boolean> {
  try {
    if (existsSync(join(cwd, ".git"))) {
      const landed = await landInTurn(cwd, () => landClone({ openshell, env, sandbox, cwd, log, label, trailer, stopping }), stopping);
      // A unit with KillMode=control-group kills this git along with the stop, so the next start tries again.
      if (!landed) unlessStopping(stopping);
      return landed;
    }
    await landInTurn(cwd, () => downloadTree({ openshell, env, sandbox, remote: `${WORK}/${basename(cwd)}`, local: cwd }), stopping);
    return true;
  } catch (error) {
    if (error instanceof LandingDeferred) throw error;
    unlessStopping(stopping);
    log(`${label}: could not copy edits back from the sandbox: ${(error as Error).message}`);
    return false;
  }
}

/** The folder name a session's worktree gets under WORK; "" for a path that names no folder. */
export const workdirName = (cwd: string): string => {
  const name = cwd ? basename(cwd) : "";
  return name && !name.startsWith(".") ? name : "";
};

/**
 * Waits while a closing session deletes a work copy: the ledger holds the folder name reserved for that delete
 * (releaseClaim), and an open staging the same folder waits for it instead of uploading a clone the rm is still
 * eating. Throws past waitMs, since a reservation outliving its delete means the delete never ended.
 */
export async function waitForWorkFree(a: { ledger: ClaimLedger; name: string; work: string; waitMs?: number; pollMs?: number }): Promise<void> {
  const deadline = Date.now() + (a.waitMs ?? WORK_FREE_WAIT_MS);
  while (a.ledger.reserved(a.name, a.work)) {
    if (Date.now() >= deadline) throw new Error(`${WORK}/${a.work} in ${a.name} is still being deleted`);
    await delay(a.pollMs ?? WORK_FREE_POLL_MS);
  }
}

/** Deletes a landed session's copy and its fetch marker from the shared sandbox; never throws. */
async function removeWork(a: { exec: Exec; sandbox: string; name: string; log: Log; label: string }): Promise<boolean> {
  const out = await a.exec(a.sandbox, ["rm", "-rf", `${WORK}/${a.name}`, `${WORK}/.fetched/${a.name}`]).catch((error: Error) => ({ code: 1, stdout: "", stderr: error.message }));
  if (out.code === 0) a.log(`${a.label}: removed ${WORK}/${a.name} from ${a.sandbox} after landing it`);
  else a.log(`${a.label}: could not remove ${WORK}/${a.name} from ${a.sandbox}: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  return out.code === 0;
}

// Lists what is directly under WORK, but temmo's own .fetched and .fetch, as five NUL-ended fields: name, state, HEAD, "sha label" lines for the
// commits it holds, and notes. A name may hold a tab or a newline, so neither separates fields. "$5" limits the listing to one name.
const LIST_WORK = String.raw`export GIT_EXEC_PATH="$2" LD_LIBRARY_PATH="$3"; [ -d "$1" ] || exit 0; [ -r "$1" ] && R=$(cd "$1" && pwd -P) || exit 1
G="$4"; put() { printf '%s\0%s\0%s\0%s\0%s\0' "$n" "$1" "$2" "$3" "$4"; }
place() { case "$1" in "$R"/*/*) echo outside ;; "$R"/*) echo linked ;; *) echo outside ;; esac; }
for d in "$1"/* "$1"/.[!.]* "$1"/..?*; do
  n="${"$"}{d##*/}"; [ -e "$d" ] || [ -L "$d" ] || continue
  [ -z "$5" ] || [ "$n" = "$5" ] || continue
  case "$n" in .fetched | .fetch) continue ;; esac
  if [ -L "$d" ] || [ ! -d "$d" ]; then put loose; continue; fi
  if [ ! -e "$d/.git" ]; then put nogit; continue; fi
  s=$("$G" -C "$d" status --porcelain 2>/dev/null) && c=$("$G" -C "$d" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) \
    && r=$("$G" -C "$d" for-each-ref --format='%(objectname) %(refname)' 2>/dev/null) && t=$("$G" -C "$d" stash list --format='%H %gd' 2>/dev/null) \
    && w=$("$G" -C "$d" worktree list --porcelain 2>/dev/null) && m=$("$G" -C "$d" ls-files -s 2>/dev/null) || { put error; continue; }
  h=$("$G" -C "$d" rev-parse --verify -q HEAD 2>/dev/null) || h=""
  if [ -n "$s" ]; then s=dirty; else s=clean; fi
  l=$("$G" -C "$d" reflog show --format=%gs HEAD 2>/dev/null | sed -n 's/^checkout: moving from \([0-9a-f]\{40,64\}\) to .*/\1 a detached HEAD/p')
  w=$(printf '%s\n' "$w" | sed -n 's/^HEAD \(.*\)/\1 a linked worktree/p')
  x=""; [ -z "$(ls -A "$c/modules" 2>/dev/null)" ] || x=submodule
  x="$x $(printf '%s\n' "$m" | grep '^160000' | while read -r _ _ _ p; do case "$p" in \"*) echo submodule ;; *) [ ! -e "$d/$p/.git" ] || echo submodule ;; esac; done)"
  if [ -f "$d/.git" ]; then case "$c" in "$R"/*) ;; *) x="$x outside" ;; esac; fi
  if [ -L "$d/.git" ]; then x="$x outside"; fi
  if [ -d "$d/.git" ]; then for g in "$c"/worktrees/*/gitdir; do
    [ -f "$g" ] || continue; g=$(cat "$g"); g="${"$"}{g%/.git}"
    case "$g" in /*) [ ! -e "$g" ] || x="$x $(place "$g")" ;; *) x="$x outside" ;; esac
  done; fi
  put "$s" "$h" "$(printf '%s\n' "$r" "$t" "$w" "$l")" "$(echo $x)"
done`;
const LISTED_FIELDS = 5;
const LINKED = "a worktree beside it uses its repository";
const NOTES = { submodule: "holds a submodule's own repository", outside: `has a linked worktree outside ${WORK}` } as const;

/** One thing directly under WORK: why it must stay ("" when it may go), and whether a worktree beside it uses its repository. */
export type WorkCopy = { name: string; keep: string; linked: boolean };
/** A closing session's own folder: its loose work landed on cwd, so changes there do not keep it. */
export type LandedCopy = { name: string; cwd: string };
type WorkQuery = { env: Env; exec: Exec; sandbox: string; owned?: Set<string>; hostRepo: string; landed?: LandedCopy; only?: string };

/** A folder name on one line, for a log or a message. */
const shownName = (name: string) => (/[\p{Cc}]/u.test(name) ? JSON.stringify(name) : name);

/**
 * What is under WORK that no live claim owns. Something may go only when it is a clone that is clean (no changed tracked files and
 * no untracked ones; ignored files do not count) and the host has its HEAD, every ref, every stash, and each detached HEAD it left
 * behind. A submodule or a worktree outside WORK keeps it unchecked. Commits dropped by a reset, an amend, a rebase or a deleted
 * branch do not count. A failed or cut-off listing is an error, so a caller never takes it for an empty WORK.
 */
export async function unclaimedWork(a: WorkQuery): Promise<{ work: WorkCopy[] } | { error: string }> {
  const listed = await a.exec(a.sandbox, ["sh", "-c", LIST_WORK, "sh", WORK, `${TOOLS}/git-core`, `${TOOLS}/lib`, `${TOOLS}/git-core/git`, a.only ?? ""]);
  if (listed.code !== 0) return { error: listed.stderr.trim() || `exit ${listed.code}` };
  const fields = listed.stdout.split("\0");
  if (fields.pop() !== "" || fields.length % LISTED_FIELDS) return { error: "the listing was cut off" };
  const work: WorkCopy[] = [];
  for (let i = 0; i < fields.length; i += LISTED_FIELDS) {
    const [name, state, head, tips, notes] = fields.slice(i, i + LISTED_FIELDS);
    if (a.owned?.has(name)) continue;
    const landed = a.landed?.name === name ? a.landed : null;
    const found = landed && state === "dirty" ? "clean" : state;
    work.push({ name, keep: await keepReason(a.env, landed ? landed.cwd : a.hostRepo, found, head, tips, notes.split(" ")), linked: notes.includes("linked") });
  }
  return { work };
}

async function keepReason(env: Env, hostRepo: string, state: string, head: string, tips: string, notes: string[]): Promise<string> {
  switch (state) {
    case "clean": break;
    case "dirty": return "uncommitted changes";
    case "nogit": return "not a git clone";
    case "loose": return "not a folder";
    default: return "git status failed";
  }
  if (notes.includes("submodule")) return NOTES.submodule;
  if (notes.includes("outside")) return NOTES.outside;
  if (!/^[0-9a-f]{40,64}$/.test(head)) return "no HEAD commit";
  if (!hostRepo) return "no host repo to check its commits against";
  const held = new Map([[head, "HEAD"]]);
  for (const line of tips.split("\n")) {
    const [sha, ...label] = line.split(" ");
    if (/[1-9a-f]/.test(sha) && !held.has(sha)) held.set(sha, label.join(" ").replace(/^refs\/heads\//, "branch ").replace(/^refs\/tags\//, "tag ").replace(/^refs\//, ""));
  }
  const known = await runTool("git", ["-C", hostRepo, "cat-file", "--batch-check"], { env, timeoutMs: GIT_TIMEOUT_MS, stdin: `${[...held.keys()].join("\n")}\n` });
  const answers = known.stdout.split("\n").filter(Boolean);
  if (known.code !== 0 || answers.length !== held.size) return `its commits could not be checked against ${hostRepo}`;
  const missing = answers.filter((line) => line.endsWith(" missing")).map((line) => line.split(" ")[0]);
  if (!missing.length) return "";
  const listed = missing.slice(0, MISSING_LISTED).map((sha) => `${held.get(sha)} ${sha.slice(0, 8)}`).join(", ");
  return `${listed}${missing.length > MISSING_LISTED ? ` and ${missing.length - MISSING_LISTED} more` : ""} ${missing.length > 1 ? "are" : "is"} not in ${hostRepo}`;
}

/**
 * Renames a copy a fresh open is about to upload over when it still holds work the host lacks: openshell replaces the folder it
 * uploads to. landed: this process landed the copy's loose work, so changes there do not count. Throws when it cannot tell.
 */
export async function setAsideWork(a: { env: Env; exec: Exec; sandbox: string; cwd: string; landed?: boolean; log: Log; label: string }): Promise<void> {
  const name = basename(a.cwd);
  const found = await unclaimedWork({ env: a.env, exec: a.exec, sandbox: a.sandbox, hostRepo: a.cwd, only: name, landed: a.landed ? { name, cwd: a.cwd } : undefined });
  if ("error" in found) throw new Error(`could not check ${WORK}/${name} in ${a.sandbox} before replacing it: ${oneLine(found.error)}`);
  const keep = found.work[0]?.keep;
  if (!keep) return;
  const aside = `${name}.kept-${new Date().toISOString().replace(/[-:.]/g, "")}`;
  const moved = await a.exec(a.sandbox, ["mv", `${WORK}/${name}`, `${WORK}/${aside}`]);
  if (moved.code !== 0) throw new Error(`could not set aside ${WORK}/${name} in ${a.sandbox}: ${oneLine(moved.stderr)}`);
  a.log(`${a.label}: moved an earlier ${WORK}/${name} in ${a.sandbox} to ${WORK}/${aside}: ${keep}`);
}

/**
 * Deletes the folders under WORK that no live claim owns, left by sessions whose release never removed them, when unclaimedWork
 * says they may go and no worktree beside them uses their repository; the rest are kept and logged.
 */
export async function sweepWork(a: {
  env: Env; exec: Exec; sandbox: string; owned: Set<string>; hostRepo: string; log: Log; label: string;
}): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  const copies = await unclaimedWork(a);
  if ("error" in copies) {
    const failed = IN_ERROR.test(copies.error);
    a.log(`${a.label}: ${failed ? failedSandboxNote(a.sandbox, "; the next session that uses it restarts it") : `could not list ${WORK} in ${a.sandbox}: ${copies.error}`}`);
    return { removed, kept };
  }
  for (const { name, keep, linked } of copies.work) {
    if (!keep && !workdirName(name)) continue;
    if (keep || linked) { kept.push(name); a.log(`${a.label}: kept ${WORK}/${shownName(name)} in ${a.sandbox}: ${keep || LINKED}`); continue; }
    if (await removeWork({ exec: a.exec, sandbox: a.sandbox, name, log: a.log, label: a.label })) removed.push(name);
  }
  if (removed.length || kept.length) a.log(`${a.label}: swept ${a.sandbox}: removed ${removed.length}, kept ${kept.length} unclaimed folder(s)`);
  return { removed, kept };
}

/** Why a sandbox no session claims must stay, or "" when it may go, per unclaimedWork. One whose copies cannot be listed stays, since its work cannot be told. */
export async function unlandedWork(a: WorkQuery): Promise<string> {
  const copies = await unclaimedWork(a).catch((error: Error) => ({ error: error.message }));
  if ("error" in copies) return `could not list its work copies: ${oneLine(copies.error)}`;
  return copies.work.filter((copy) => copy.keep).map((copy) => `${shownName(copy.name)} (${copy.keep})`).join(", ");
}

/** The session's own folder for a close's checks; null when a landing copied all of it (a host folder with no git) or there is none. */
export function ownCopy(cwd: string): LandedCopy | null {
  return cwd && existsSync(join(cwd, ".git")) ? { name: basename(cwd), cwd } : null;
}

const heldNote = (sandbox: string, name: string, why: string) => `Kept ${WORK}/${name} in sandbox ${sandbox}: it holds work that is not on the host (${why}). Copy it out before you delete the sandbox.`;

// Lists the gitignored files of every git copy directly under WORK, one NUL-ended pair per copy: the copy's name and its
// files joined by newlines, as git lists them. A Cargo worktree's target/ is dropped here, as in lib/prune.ts; the rest of
// the rebuildable output (lib/prune.ts's allowlist) is filtered when the pairs are read.
const LIST_IGNORED = String.raw`export GIT_EXEC_PATH="$2" LD_LIBRARY_PATH="$3"; [ -d "$1" ] || exit 0
G="$4"
for d in "$1"/* "$1"/.[!.]* "$1"/..?*; do
  [ -d "$d" ] || continue
  [ -e "$d/.git" ] || continue
  f=$("$G" -C "$d" ls-files --others --ignored --exclude-standard -z 2>/dev/null | tr '\0' '\n')
  if [ -n "$f" ] && [ -f "$d/Cargo.toml" ]; then f=$(printf '%s\n' "$f" | grep -Ev '^target(/|$)' || true); fi
  [ -n "$f" ] || continue
  printf '%s\0%s\0' "${"$"}{d##*/}" "$f"
done`;

/** How many of a copy's ignored files a note names. */
const IGNORED_LISTED = 5;

/**
 * The gitignored files each work copy under WORK holds beyond what a rebuild recreates (lib/prune.ts's allowlist, and a
 * Cargo worktree's target/): files that never reach the host, because a landing carries commits and tracked content only.
 * A listing that fails reads as none, so a close never fails on it.
 */
async function ignoredWorkFiles(a: { exec: Exec; sandbox: string }): Promise<{ name: string; files: string[] }[]> {
  const listed = await a.exec(a.sandbox, ["sh", "-c", LIST_IGNORED, "sh", WORK, `${TOOLS}/git-core`, `${TOOLS}/lib`, `${TOOLS}/git-core/git`]).catch(() => null);
  if (!listed || listed.code !== 0) return [];
  const fields = listed.stdout.split("\0");
  if (fields.pop() !== "") return [];
  const copies: { name: string; files: string[] }[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const files = fields[i + 1].split("\n").filter(Boolean).filter((file) => !isAllowedIgnored(file));
    if (files.length) copies.push({ name: fields[i], files });
  }
  return copies;
}

/** The copies' ignored files as one line for a log or a message: each copy's path and up to IGNORED_LISTED of its files. */
const ignoredListed = (copies: { name: string; files: string[] }[]) => copies
  .map((copy) => `${WORK}/${shownName(copy.name)} (${copy.files.slice(0, IGNORED_LISTED).join(", ")}${copy.files.length > IGNORED_LISTED ? `, and ${copy.files.length - IGNORED_LISTED} more` : ""})`)
  .join(", ");

/**
 * Whether the sandbox must stay after its last session closed, per unlandedWork; logs why, and tells the operator when the
 * session's own folder is a reason. A landing copies only HEAD and loose work, so a landed folder's other commits are checked too.
 * Ignored files never reach the host: it notes them too, before the answer, so a delete cannot take them unannounced.
 * When only other folders keep the sandbox, the session's landed one goes, unless mayRemove, asked last, says it is still in use.
 */
export async function keepAfterClose(a: {
  env: Env; exec: Exec; sandbox: string; project: string; cwd: string; own: LandedCopy | null; landed: boolean; mayRemove: () => boolean; log: Log; label: string; tell?: Tell;
}): Promise<boolean> {
  const copied = a.landed && !a.own && a.cwd ? new Set([basename(a.cwd)]) : undefined;
  const query = { env: a.env, exec: a.exec, sandbox: a.sandbox, owned: copied, hostRepo: projectRoot(a.env, a.project), ...(a.landed && a.own ? { landed: a.own } : {}) };
  const copies = await unclaimedWork(query).catch((error: Error) => ({ error: error.message }));
  const held = "error" in copies ? [] : copies.work.filter((copy) => copy.keep);
  const why = "error" in copies ? `could not list its work copies: ${oneLine(copies.error)}` : held.map((copy) => `${shownName(copy.name)} (${copy.keep})`).join(", ");
  const ignored = await ignoredWorkFiles({ exec: a.exec, sandbox: a.sandbox });
  if (ignored.length) {
    const what = ignoredListed(ignored);
    a.log(`${a.label}: sandbox ${a.sandbox} ${why ? "stays with" : "goes with"} ignored files that never reach the host: ${what}`);
    await a.tell?.(why
      ? `Kept sandbox ${a.sandbox}: ignored files in its work copies never reach the host and stay only there (${what}). Copy them out before you delete the sandbox.`
      : `Sandbox ${a.sandbox} is deleted with ignored files that never reached the host (${what}).`);
  }
  if (!why) return false;
  a.log(`${a.label}: kept sandbox ${a.sandbox}: ${a.landed ? "" : "this session's work did not land; "}${why}`);
  const mine = held.find((copy) => copy.name === basename(a.cwd));
  if (mine) await a.tell?.(heldNote(a.sandbox, mine.name, mine.keep));
  const work = a.landed && a.own ? workdirName(a.own.cwd) : "";
  const done = work && !("error" in copies) && copies.work.some((copy) => copy.name === work && !copy.keep && !copy.linked);
  if (done && a.mayRemove()) await removeWork({ exec: a.exec, sandbox: a.sandbox, name: work, log: a.log, label: a.label });
  return true;
}

/** The host repo of a registered project, whose objects every one of its worktrees shares; "" when none is registered. */
export function projectRoot(env: Env, project: string): string {
  const found = listProjects(env).find((p: { project?: unknown; root?: unknown }) => p.project === project && typeof p.root === "string");
  return found ? String(found.root) : "";
}

/** Whether a restored record holds a session sandbox: openshell, not ended, addressed, and not a builder's (a builder settles its own work in lib/builder/settle.ts). */
export function claimableRecord(record: unknown): boolean {
  const r = record as { place?: unknown; status?: unknown; address?: unknown; builder?: unknown } | null | undefined;
  return r?.place === "openshell" && r.status !== "ended" && !!r.address && !r.builder;
}

/** `openshell sandbox exec` with no workdir and no env: the probe both adapters run. */
export function makeExec(openshell: string, env: Env): Exec {
  return (name, command) => runTool(openshell, execArgv({ openshell, sandbox: name, command }).slice(1), { env });
}

/** Uploads the harness binary when `test -x bin` fails, renaming it to the launcher path. */
export async function ensureSandboxBinary(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; local: string; remoteDir: string; bin: string; harnessName: string; pollMs?: number;
}): Promise<void> {
  if ((await a.exec(a.sandbox, ["test", "-x", a.bin])).code === 0) return;
  // Right after a gateway restart the sandbox exists but refuses uploads until it is ready.
  await whenSandboxReady(() => uploadFile({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, local: a.local, remoteDir: a.remoteDir }), { pollMs: a.pollMs });
  if (basename(a.local) !== basename(a.bin)) {
    const moved = await a.exec(a.sandbox, ["mv", `${a.remoteDir}/${basename(a.local)}`, a.bin]);
    if (moved.code !== 0) throw new Error(`could not install ${a.harnessName} in ${a.sandbox}: ${moved.stderr.trim()}`);
  }
}

/** Links the worktree's node_modules into the sandbox clone, uploading it once per package-lock.json content. */
export async function linkDeps(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; workdir: string;
}): Promise<void> {
  const local = real(join(a.cwd, "node_modules"));
  const lock = join(a.cwd, "package-lock.json");
  if (!local || !existsSync(lock)) return;
  const remote = `${DEPS}/${createHash("sha256").update(readFileSync(lock)).digest("hex").slice(0, 16)}`;
  if ((await a.exec(a.sandbox, ["test", "-d", `${remote}/${basename(local)}`])).code !== 0) {
    await uploadTree({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, local, remote, gitIgnore: false });
  }
  // The repo's "node_modules/" pattern does not ignore a symlink, so the clone's own exclude file does.
  const linked = await a.exec(a.sandbox, ["sh", "-c", 'ln -sfn "$1" "$2/node_modules" && grep -qx node_modules "$2/.git/info/exclude" 2>/dev/null || { mkdir -p "$2/.git/info" && echo node_modules >> "$2/.git/info/exclude"; }', "sh", `${remote}/${basename(local)}`, a.workdir]);
  if (linked.code !== 0) throw new Error(`could not link node_modules in ${a.sandbox}: ${linked.stderr.trim()}`);
}

/**
 * Lands the sandbox clone's commits on the host worktree without downloading the clone (a clone with its history runs to
 * gigabytes): one git bundle of what is new since the host HEAD travels alone. Uncommitted work stays in the sandbox.
 * Returns how many commits landed; throws when the host worktree moved on or cannot fast-forward.
 * Takes its turn on the worktree (landInTurn): the turn-end land, request_pr's land and a close can overlap. A later land finds
 * the earlier one's commits already there.
 */
export function landCommits(a: LandArgs): Promise<number> {
  return landInTurn(a.cwd, () => landCommitsNow(a), a.stopping);
}

type LandArgs = { openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; landing: Landing; stopping?: Stopping };

/** The host's newest commits (up to HOST_ONLY_SCAN) that the sandbox clone lacks: those before the first one it has. */
async function sandboxLacks(a: LandArgs, repo: string, sandboxGit: string): Promise<[string, string][]> {
  const commits = shaSubjects(await git(a.cwd, ["log", "--format=%H%x09%s", "-n", String(HOST_ONLY_SCAN), "HEAD"], a.env).catch(() => ""));
  if (!commits.length) return [];
  const found = await a.exec(a.sandbox, ["sh", "-c", 'g="$1"; r="$2"; shift 2; for s; do "$g" -C "$r" cat-file -e "$s^{commit}" 2>/dev/null && { echo "$s"; exit 0; }; done', "sh", sandboxGit, repo, ...commits.map(([sha]) => sha)]).catch(() => null);
  if (!found || found.code !== 0) return [];
  const first = commits.findIndex(([sha]) => sha === found.stdout.trim());
  return first < 0 ? commits : commits.slice(0, first);
}

async function landCommitsNow(a: LandArgs): Promise<number> {
  const base = (await git(a.cwd, ["rev-parse", "HEAD"], a.env)).trim();
  const repo = `${WORK}/${basename(a.cwd)}`;
  const sandboxGit = `${TOOLS}/bin/git`;
  const counted = await a.exec(a.sandbox, [sandboxGit, "-C", repo, "rev-list", "--count", `${base}..HEAD`]);
  if (counted.code !== 0) {
    const lacking = await sandboxLacks(a, repo, sandboxGit);
    throw new Error(`the sandbox clone does not have the host's ${base.slice(0, 8)}: ${lacking.length ? lacksHostCommits(lacking) : counted.stderr.trim() || `exit ${counted.code}`}`);
  }
  const ahead = Number(counted.stdout.trim()) || 0;
  if (!ahead) return 0;
  // One sandbox serves every session of the project, so each worktree bundles into its own folder.
  const remote = `${OUT}/land/${basename(a.cwd)}`;
  // bundle runs git-pack-objects, which the uploaded git finds through the tool env that exec does not pass.
  const made = await a.exec(a.sandbox, ["sh", "-c", 'export GIT_EXEC_PATH="$5" LD_LIBRARY_PATH="$6"; rm -rf "$1" && mkdir -p "$1" && "$2" -C "$3" bundle create "$1/land.bundle" "$4..HEAD"', "sh", remote, sandboxGit, repo, base, `${TOOLS}/git-core`, `${TOOLS}/lib`]);
  if (made.code !== 0) throw new Error(`could not bundle the sandbox commits: ${made.stderr.trim() || `exit ${made.code}`}`);
  const incoming = mkdtempSync(join(tmpdir(), "temmo-sandbox-land-"));
  try {
    await downloadTree({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, remote, local: incoming });
    unlessStopping(a.stopping);
    await git(a.cwd, ["fetch", "--quiet", join(incoming, "land.bundle"), "HEAD"], a.env);
    const to = (await git(a.cwd, ["rev-parse", "FETCH_HEAD"], a.env)).trim();
    try {
      await git(a.cwd, ["merge", "--quiet", "--ff-only", to], a.env);
    } catch (error) {
      const old = await followRewrite(a.cwd, to, a.env).catch(() => "");
      if (!old) throw error;
      a.log(`${a.landing.label}: followed a rewritten branch on ${a.cwd}: ${old.slice(0, 12)} -> ${to.slice(0, 12)} from the sandbox`);
      return ahead;
    }
    a.log(`${a.landing.label}: landed ${ahead} commit(s) from the sandbox on ${a.cwd}`);
    return ahead;
  } finally {
    rmSync(incoming, { recursive: true, force: true });
    await a.exec(a.sandbox, ["rm", "-rf", remote]).catch(() => undefined);
  }
}

/** A sandbox clone branch request_pr lands on the host as target (refs/heads/<target>); the push to origin is separate. */
export type BranchLanding = { name: string; target: string };
/** syncBack's options: commitsOnly lands the clone's HEAD commits; branch lands one named clone branch instead. */
export type SyncBackOpts = { commitsOnly?: boolean; branch?: BranchLanding };

/**
 * Copies one branch of the sandbox clone to the host repo as refs/heads/<target>, for request_pr's branch: a bundle of
 * what the host lacks travels (the whole branch when the clone lacks the host HEAD), and the host ref follows the clone
 * branch even after a rebase; origin is never force-pushed (lib/land.ts pushes a rewrite to <target>-r<n>). Runs in
 * landCommits's per-worktree queue. Returns the landed sha.
 */
export function landSandboxBranch(a: LandArgs & { branch: BranchLanding }): Promise<string> {
  return landInTurn(a.cwd, () => landBranchNow(a), a.stopping);
}

async function landBranchNow(a: LandArgs & { branch: BranchLanding }): Promise<string> {
  const { name, target } = a.branch;
  const valid = (ref: string) => /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) && !ref.includes("..") && !ref.endsWith(".lock");
  if (!valid(name) || !valid(target)) throw new Error(`invalid branch: ${valid(name) ? target : name}`);
  const repo = `${WORK}/${basename(a.cwd)}`;
  const sandboxGit = `${TOOLS}/bin/git`;
  const tip = await a.exec(a.sandbox, [sandboxGit, "-C", repo, "rev-parse", "--verify", "-q", `refs/heads/${name}^{commit}`]);
  const sha = tip.stdout.trim();
  if (tip.code !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`the sandbox clone has no branch ${name}`);
  const known = await runTool("git", ["-C", a.cwd, "cat-file", "-e", `${sha}^{commit}`], { env: a.env, timeoutMs: GIT_TIMEOUT_MS });
  if (known.code !== 0) {
    const base = (await git(a.cwd, ["rev-parse", "HEAD"], a.env)).trim();
    const shared = (await a.exec(a.sandbox, [sandboxGit, "-C", repo, "cat-file", "-e", `${base}^{commit}`])).code === 0;
    const remote = `${OUT}/land-branch/${basename(a.cwd)}`;
    const made = await a.exec(a.sandbox, ["sh", "-c", 'export GIT_EXEC_PATH="$1" LD_LIBRARY_PATH="$2"; d="$3" g="$4" r="$5"; shift 5; rm -rf "$d" && mkdir -p "$d" && "$g" -C "$r" bundle create "$d/land.bundle" "$@"',
      "sh", `${TOOLS}/git-core`, `${TOOLS}/lib`, remote, sandboxGit, repo, `refs/heads/${name}`, ...(shared ? [`^${base}`] : [])]);
    if (made.code !== 0) throw new Error(`could not bundle sandbox branch ${name}: ${made.stderr.trim() || `exit ${made.code}`}`);
    const incoming = mkdtempSync(join(tmpdir(), "temmo-sandbox-branch-"));
    try {
      await downloadTree({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, remote, local: incoming });
      unlessStopping(a.stopping);
      await git(a.cwd, ["fetch", "--quiet", join(incoming, "land.bundle"), `refs/heads/${name}`], a.env);
    } finally {
      rmSync(incoming, { recursive: true, force: true });
      await a.exec(a.sandbox, ["rm", "-rf", remote]).catch(() => undefined);
    }
  }
  await git(a.cwd, ["update-ref", `refs/heads/${target}`, sha], a.env);
  a.log(`${a.landing.label}: landed sandbox branch ${name} ${sha.slice(0, 12)} on the host as ${target}`);
  return sha;
}

/**
 * Brings origin into the sandbox clone, which has no remote of its own (the reverse of landCommits): the host worktree
 * fetches origin, bundles the ref down to what the clone already has, and the clone updates its own
 * refs/remotes/origin/<ref>. A marker file in the sandbox remembers the last sha delivered per ref, so the first fetch
 * of a ref ships it whole and later ones carry only the new commits. Returns the sha and the commit count carried.
 */
export async function fetchIntoSandbox(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; ref: string;
}): Promise<{ sha: string; count: number }> {
  const ref = a.ref;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) || ref.includes("..")) throw new Error(`invalid ref: ${ref}`);
  await git(a.cwd, ["fetch", "--quiet", "origin", `+refs/heads/${ref}:refs/remotes/origin/${ref}`], a.env);
  const sha = (await git(a.cwd, ["rev-parse", `refs/remotes/origin/${ref}`], a.env)).trim();
  const repo = `${WORK}/${basename(a.cwd)}`;
  const sandboxGit = `${TOOLS}/bin/git`;
  // Per clone: clones of other worktrees share the sandbox and its WORK folder.
  const marker = `${WORK}/.fetched/${basename(a.cwd)}/${ref.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  const have = await a.exec(a.sandbox, ["cat", marker]);
  const since = /^[a-f0-9]{40}$/.test(have.stdout.trim()) ? have.stdout.trim() : "";
  // A shared history lets the bundle carry only what the clone lacks; a force-push or the first fetch ships the ref whole.
  if (since === sha) {
    a.log(`origin/${ref} ${sha.slice(0, 8)} is already in ${a.sandbox}`);
    return { sha, count: 0 };
  }
  const ancestor = since !== "" && (await runTool("git", ["-C", a.cwd, "merge-base", "--is-ancestor", since, sha], { env: a.env })).code === 0;
  const count = Number((await git(a.cwd, ["rev-list", "--count", ancestor ? `${since}..${sha}` : sha], a.env)).trim()) || 0;
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-fetch-"));
  const bundle = join(dir, "origin.bundle");
  try {
    await git(a.cwd, ["bundle", "create", bundle, ancestor ? `${since}..refs/remotes/origin/${ref}` : `refs/remotes/origin/${ref}`], a.env);
    await uploadFile({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, local: bundle, remoteDir: `${WORK}/.fetch` });
    // fetch runs git-fetch-pack and git-index-pack, which the uploaded git finds through the tool env that exec does not pass.
    const fetched = await a.exec(a.sandbox, ["sh", "-c",
      'export GIT_EXEC_PATH="$4" LD_LIBRARY_PATH="$5"; "$1" -C "$2" fetch --quiet --force "$3" "refs/remotes/origin/$6:refs/remotes/origin/$6" && mkdir -p "$(dirname "$7")" && printf "%s" "$8" > "$7"',
      "sh", sandboxGit, repo, `${WORK}/.fetch/origin.bundle`, `${TOOLS}/git-core`, `${TOOLS}/lib`, ref, marker, sha]);
    if (fetched.code !== 0) throw new Error(`could not fetch into the sandbox clone: ${fetched.stderr.trim() || `exit ${fetched.code}`}`);
    a.log(`fetched origin/${ref} ${sha.slice(0, 8)} (${count} commit(s)) into ${a.sandbox}`);
    return { sha, count };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await a.exec(a.sandbox, ["rm", "-f", `${WORK}/.fetch/origin.bundle`]).catch(() => undefined);
  }
}

/**
 * Lands the sandbox's work on the host worktree. By default it refuses uncommitted work in the sandbox clone first and
 * copies the clone (land finish, close). With commitsOnly it lands just the commits, whatever is uncommitted (a turn's end), and
 * returns how many landed. With branch it lands that clone branch alone (landSandboxBranch) and returns its sha.
 */
export async function syncBackWork(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; landing: Landing; stopping?: Stopping;
} & SyncBackOpts): Promise<number | string | void> {
  if (a.branch) return landSandboxBranch({ ...a, branch: a.branch });
  if (a.commitsOnly) return landCommits(a);
  const status = await a.exec(a.sandbox, [`${TOOLS}/bin/git`, "-C", `${WORK}/${basename(a.cwd)}`, "status", "--porcelain"]);
  if (status.code !== 0) throw new Error(`git status in the sandbox failed: ${status.stderr.trim() || `exit ${status.code}`}`);
  if (status.stdout.trim()) throw new Error("commit your work in the sandbox first");
  // syncSandboxBack never throws; its last log line says why it failed, and the refusal carries it.
  let cause = "";
  const log: Log = (line) => { cause = line; a.log(line); };
  if (!(await syncSandboxBack({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, cwd: a.cwd, log, label: a.landing.label, trailer: a.landing.trailer, stopping: a.stopping }))) {
    throw new Error(`could not copy the sandbox commits to the host worktree: ${cause || "no cause was logged"}`);
  }
}

/**
 * Lands the session's work, drops its claim, and deletes its copy from the sandbox once the host has all of it and no other claim
 * owns it; with the last claim it runs stopBox and deletes the sandbox, unless keepAfterClose says it must stay. A copy whose landing
 * failed stays, and so does one whose session goes on (keepWork: a pad restart or an operator restart closes the handle, not the session).
 * A copy's folder name stays reserved in the ledger while its delete runs, so a session opening it waits (waitForWorkFree).
 * Once the runner is stopping it throws LandingDeferred before the landing, with the claim, the copy and the sandbox untouched.
 */
export function releaseClaim(a: ReleaseArgs): Promise<boolean> {
  return track(releaseClaimNow(a));
}

type ReleaseArgs = {
  openshell: string; env: Env; ledger: ClaimLedger;
  name: string; id: string; project: string; owner: string; cwd: string;
  log: Log; landing: Landing;
  exec?: Exec;
  forgetWork?: (cwd: string) => void;
  stopBox?: () => Promise<void>;
  keepWork?: boolean;
  tell?: Tell;
  stopping?: Stopping;
};

async function releaseClaimNow(a: ReleaseArgs): Promise<boolean> {
  if (!a.ledger.holds(a.name, a.id)) return true;
  unlessStopping(a.stopping);
  const exec = a.exec ?? makeExec(a.openshell, a.env);
  const label = a.landing.label;
  // Read before the landing: a download into a host folder with no git may bring a .git along.
  const own = ownCopy(a.cwd);
  let ok = true;
  if (a.cwd) ok = await syncSandboxBack({ openshell: a.openshell, env: a.env, sandbox: a.name, cwd: a.cwd, log: a.log, label, trailer: a.landing.trailer, stopping: a.stopping });
  a.forgetWork?.(a.cwd);
  const last = a.ledger.drop(a.name, a.id);
  // The last claim deletes the whole sandbox below; before that, a landed copy no other session uses goes now.
  const work = workdirName(a.cwd);
  if (!last) {
    if (ok && !a.keepWork && work) {
      // The folder name stays reserved for the delete: a session opening it waits instead of staging into a folder the rm is still eating.
      a.ledger.reserve(a.name, work);
      try {
        if (!a.ledger.workdirs(a.name).has(work)) await removeLanded({ ...a, exec, label, own, work });
      } finally {
        a.ledger.unreserve(a.name, work);
      }
    }
    return ok;
  }
  if (a.stopBox) await a.stopBox();
  // The close may delete this session's copy while the sandbox stays for other folders; the reservation makes an
  // open of the folder wait for that delete instead of staging into it.
  if (work) a.ledger.reserve(a.name, work);
  let kept: boolean;
  try {
    kept = await keepAfterClose({ ...a, exec, label, sandbox: a.name, own, landed: ok, mayRemove: () => !a.keepWork && !a.ledger.workdirs(a.name).has(work) });
  } finally {
    if (work) a.ledger.unreserve(a.name, work);
  }
  if (kept) return ok;
  const out = await destroyOwnedSandboxes({ openshell: a.openshell, env: a.env, project: a.project, kind: "session", owner: a.owner, log: a.log });
  if (!out.ok) a.log(`${label}: could not delete sandbox ${a.name}: ${out.detail}`);
  return ok && out.ok;
}

// Deletes a landed copy from a sandbox other sessions still use, unless it holds a commit the host lacks; then the operator is told.
async function removeLanded(a: { env: Env; exec: Exec; name: string; work: string; own: LandedCopy | null; log: Log; label: string; tell?: Tell }): Promise<void> {
  if (a.own) {
    const found = await unclaimedWork({ env: a.env, exec: a.exec, sandbox: a.name, hostRepo: a.own.cwd, landed: a.own, only: a.work }).catch((error: Error) => ({ error: error.message }));
    const why = "error" in found ? `could not check it: ${oneLine(found.error)}` : found.work.map((copy) => copy.keep || (copy.linked ? LINKED : "")).join("");
    if (why) {
      a.log(`${a.label}: kept ${WORK}/${a.work} in ${a.name}: ${why}`);
      if (why !== LINKED) await a.tell?.(heldNote(a.name, a.work, why));
      return;
    }
  }
  await removeWork({ exec: a.exec, sandbox: a.name, name: a.work, log: a.log, label: a.label });
}
