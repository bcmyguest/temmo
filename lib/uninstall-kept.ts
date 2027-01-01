/** What `temmo uninstall` leaves behind: each thing with the command that removes it. Reads only, and runs none of them. */
import fs from "node:fs";
import path from "node:path";
import { claudeConfigDir } from "./claude-socket.ts";
import { configDir, listProjects, stateDir } from "./config.ts";
import { pgDataDir } from "./postgres.ts";
import type { Run, Which } from "./setup-services.ts";
import { appDir, LABEL_PREFIX, PACKAGE_NAME, repoDir } from "./names.ts";
import { parseSandboxList } from "./sandbox.ts";
import { isNpmGlobal, temmoOnPath } from "./temmo-command.ts";

type Env = NodeJS.ProcessEnv;
export interface Kept { what: string; command: string }

const TIMEOUT_MS = 15_000;
const POSTGRES_IMAGE = "postgres:17";
const IMAGE_PREFIX = "localhost/temmo-sandbox-";
// Names `temmo` gives the branches and worktree folders it makes (lib/sessions/launch.ts, lib/builder/state.ts, lib/land-member.ts).
const OWN_BRANCHES = ["refs/heads/temmo", "refs/heads/builder"];
const OWN_WORKTREE = /^(temmo|ai-collab|team)-/;
const OPENSHELL_DOCS = "https://docs.nvidia.com/openshell/latest/about/installation";

/** One shell word: quoted only when it must be. */
export const shellWord = (text: string): string => /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

/** Worktrees, branches and archived refs Temmo made in one repo. */
function gitLeftovers(root: string, run: Run): Kept[] {
  const git = (...args: string[]) => { const r = run("git", ["-C", root, ...args], { timeout: TIMEOUT_MS }); return r.code === 0 ? r.stdout : ""; };
  const at = `git -C ${shellWord(root)}`;
  const folders = git("worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  const branches = git("for-each-ref", "--format=%(refname:short)", ...OWN_BRANCHES).split("\n").filter(Boolean);
  const archived = git("for-each-ref", "--format=%(refname)", "refs/temmo").split("\n").filter(Boolean);
  return [
    // The first entry is the repo's own checkout.
    ...folders.slice(1).filter((dir) => OWN_WORKTREE.test(path.basename(dir))).map((dir) => ({ what: `worktree ${dir} (git refuses while it holds unsaved work)`, command: `${at} worktree remove ${shellWord(dir)}` })),
    ...(branches.length ? [{ what: `${branches.length} branch(es) in ${root}, merged or not`, command: `${at} branch -D ${branches.map(shellWord).join(" ")}` }] : []),
    ...(archived.length ? [{ what: `${archived.length} archived ref(s) of pruned work in ${root}`, command: `${at} for-each-ref --format='delete %(refname)' refs/temmo | ${at} update-ref --stdin` }] : []),
  ];
}

function images({ env, run, which }: { env: Env; run: Run; which: Which }): Kept[] {
  if (!which("docker", env)) return [];
  const tags = run("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"], { env, timeout: TIMEOUT_MS }).stdout.split("\n");
  const own = tags.filter((tag) => tag.startsWith(IMAGE_PREFIX));
  return [
    ...(own.length ? [{ what: `${own.length} sandbox image(s)`, command: `docker image rm ${own.join(" ")}` }] : []),
    ...(tags.includes(POSTGRES_IMAGE) ? [{ what: `the image ${POSTGRES_IMAGE}, which another project may use`, command: `docker image rm ${POSTGRES_IMAGE}` }] : []),
  ];
}

/** OpenShell is its own product, so its sandboxes and its removal are its own commands. */
function openshellNote({ env, run, which }: { env: Env; run: Run; which: Which }): string[] {
  const bin = which("openshell", env);
  if (!bin) return [];
  let names: string[] = [];
  const list = run(bin, ["sandbox", "list", "-o", "json"], { env, timeout: TIMEOUT_MS });
  try { names = parseSandboxList(list.stdout).filter((s) => s.labels?.[`${LABEL_PREFIX}managed`] === "true").map((s) => String(s.name)); } catch { /* the gateway is down; the link still helps */ }
  return ["  - OpenShell, which Temmo does not remove. NVIDIA's steps for each system:", `      ${OPENSHELL_DOCS}`,
    ...(names.length ? [`    It still holds ${names.length} sandbox(es) Temmo made, and any work in them: ${names.join(", ")}`] : [])];
}

/** Everything that stays, in the order that removes it cleanly: worktrees sit inside the state folder, and its data needs Docker. */
export function keptItems({ env, run, which }: { env: Env; run: Run; which: Which }): Kept[] {
  const roots = listProjects(env).map((project) => String(project.root)).filter((root) => fs.existsSync(root));
  const data = pgDataDir(env);
  const globalBin = temmoOnPath(env);
  const folder = (what: string, dir: string): Kept[] => fs.existsSync(dir) ? [{ what: `${what}: ${dir}`, command: `rm -rf ${shellWord(dir)}` }] : [];
  return [
    ...roots.flatMap((root) => gitLeftovers(root, run)),
    ...roots.flatMap((root) => folder("a project's notes and settings, maybe committed", repoDir(root))),
    // Another user ID owns these files, so a container deletes them; no sudo.
    ...(fs.existsSync(data) ? [{ what: `messages, threads and workflows in Postgres: ${data}`, command: `docker run --rm -v ${shellWord(`${path.dirname(data)}:/parent`)} ${POSTGRES_IMAGE} rm -rf ${shellWord(`/parent/${path.basename(data)}`)}` }] : []),
    ...folder("logs and session records (after Postgres and the worktrees above)", stateDir(env)),
    ...folder("settings and tokens, with the Postgres password", configDir(env)),
    ...folder("task lists", path.join(appDir("data", env), "tasks")),
    ...folder("Claude Code's cached copy of the plugin", path.join(claudeConfigDir(env), "plugins", "cache", "temmo")),
    ...images({ env, run, which }),
    ...(globalBin && isNpmGlobal(globalBin) ? [{ what: `npm's global package, ${globalBin}`, command: `npm uninstall -g ${PACKAGE_NAME}` }] : []),
  ];
}

/** The printed list; "" when nothing stays. */
export function keptReport(machine: { env: Env; run: Run; which: Which }): string {
  const lines = [...keptItems(machine).flatMap(({ what, command }) => [`  - ${what}`, `      ${command}`]), ...openshellNote(machine)];
  return lines.length ? ["Kept, because it is yours. To delete one too, run the command under it after the uninstall, from the top:", ...lines].join("\n") : "";
}
