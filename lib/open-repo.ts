// Open a repo as a temmo project from the UI: list GitHub and local candidates, clone when needed, register it in
// projects.json and switch its factory on. The runner and the UI pick new projects.json entries up within a minute.
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { autoDefaults, configDir, listProjects, originIdentity, projectName, stateDir } from "./config.ts";
import { setFactoryOn } from "./factory-switch.ts";
import { missionPath } from "./factory-tick.ts";
import { execRun, type LandRun } from "./land.ts";
import { MISSION_VERSION, parseMission, renderMission, validateMission, writeMission } from "./mission.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- projects.json entries are user JSON
type Json = any;

export const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_LIMIT = 100;
// The opening mission is a paragraph or two; the PM turns it into goals.
export const MISSION_TEXT_MAX = 4000;
// What GitHub last listed, per runner of gh.
const lastListed = new WeakMap<LandRun, { at: number; stdout: string }>();
const BUS_KEYS = ["url", "tokenFile", "peers"];

export class OpenRepoError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export type RepoChoices = {
  github: { repo: string; pushedAt: string; local: string | null; mission: boolean | null }[];
  local: { root: string; origin: string; committedAt: string; mission: boolean }[];
  githubError: string | null;
  /** Set on an answer that did not ask GitHub: when it last listed its repos, 0 when it has not yet. */
  asOf?: number;
  home: string;
};
export type Opened = { project: string; root: string; cloned: boolean; mission: string; missionExists: boolean; missionWritten: boolean };

const home = (env: NodeJS.ProcessEnv) => path.resolve(env.HOME || homedir());
const isGitRoot = (dir: string) => existsSync(path.join(dir, ".git"));
const hasMission = (root: string) => { try { return existsSync(path.join(root, missionPath(root))); } catch { return false; } };

/** The GitHub identity owner/name of an origin identity such as github.com/owner/name, or "". */
function githubRepo(origin: string): string {
  const match = /^github\.com\/([^/]+\/[^/]+)$/.exec(origin);
  return match ? match[1] : "";
}

/** Roots and origins of the registered projects, to hide repos already open. */
function registered(env: NodeJS.ProcessEnv) {
  const projects = listProjects(env);
  return {
    roots: new Set(projects.map((p: Json) => path.resolve(p.root))),
    origins: new Set(projects.map((p: Json) => originIdentity(p.root)).filter(Boolean)),
    names: new Set(projects.map((p: Json) => String(p.project))),
  };
}

/** Git repos directly under the home folder, by origin identity. */
function homeRepos(env: NodeJS.ProcessEnv): { root: string; origin: string }[] {
  const dir = home(env);
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((name) => !name.startsWith(".")).map((name) => path.join(dir, name))
    .filter((root) => { try { return statSync(root).isDirectory() && isGitRoot(root); } catch { return false; } })
    .map((root) => ({ root, origin: originIdentity(root) }));
}

/**
 * The repos the operator can open: their GitHub repos (with a local clone when one exists) and local git repos under home, minus open projects.
 * held asks GitHub nothing and gives the repos it last listed.
 */
export async function repoChoices({ env = process.env, run = execRun, held = false }: { env?: NodeJS.ProcessEnv; run?: LandRun; held?: boolean } = {}): Promise<RepoChoices> {
  const taken = registered(env);
  const local = await Promise.all(homeRepos(env).filter((repo) => !taken.roots.has(repo.root) && !(repo.origin && taken.origins.has(repo.origin)))
    .map(async (repo) => {
      const last = await run("git", ["log", "-1", "--format=%cI"], { cwd: repo.root, encoding: "utf8", env });
      return { ...repo, committedAt: last.status === 0 ? String(last.stdout).trim() : "", mission: hasMission(repo.root) };
    }));
  const byRepo = new Map<string, string>(local.flatMap((repo): [string, string][] => githubRepo(repo.origin) ? [[githubRepo(repo.origin), repo.root]] : []));
  let github: RepoChoices["github"] = [];
  let githubError: string | null = null;
  const last = lastListed.get(run);
  const listed = held ? { status: 0, stdout: last?.stdout ?? "[]", stderr: "" } : await run("gh", ["repo", "list", "--no-archived", "--limit", String(REPO_LIMIT), "--json", "nameWithOwner,pushedAt"], { encoding: "utf8", env })
    .catch((error: NodeJS.ErrnoException) => ({ status: null, stdout: "", stderr: error.code === "ENOENT" ? "gh is not installed" : error.message }));
  if (listed.status === 0) {
    try {
      github = (JSON.parse(String(listed.stdout)) as Json[])
        .filter((item) => GITHUB_REPO.test(item.nameWithOwner) && !taken.origins.has(`github.com/${item.nameWithOwner}`))
        .map((item) => {
          const clone = byRepo.get(item.nameWithOwner) ?? null;
          return { repo: item.nameWithOwner, pushedAt: String(item.pushedAt ?? ""), local: clone, mission: clone ? hasMission(clone) : null };
        });
      if (!held) lastListed.set(run, { at: Date.now(), stdout: String(listed.stdout) });
    } catch { githubError = "gh repo list printed invalid JSON"; }
  } else githubError = String(listed.stderr || "").trim().split("\n").at(-1) || `gh repo list exited ${listed.status}`;
  const cloned = new Set(github.map((item) => item.local).filter(Boolean));
  return { github, local: local.filter((repo) => !cloned.has(repo.root)), githubError, ...(held ? { asOf: last?.at ?? 0 } : {}), home: home(env) };
}

/** A project name for root not used by another project: the folder name, then -2, -3, … */
function freeName(root: string, names: Set<string>): string {
  const base = projectName(path.basename(root)) || "repo";
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base.slice(0, 21)}-${n}`;
    if (!names.has(name)) return name;
  }
}

/** Appends one entry to projects.json through a temp file, keeping the existing entries as written. */
function register(env: NodeJS.ProcessEnv, entry: Json): void {
  const file = path.join(configDir(env), "projects.json");
  let list: Json[] = [];
  if (existsSync(file)) {
    // A corrupt projects.json is refused, not overwritten: it holds the operator's other projects.
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(file, "utf8")); } catch (error) { throw new OpenRepoError(500, `${file} is unreadable: ${(error as Error).message}`); }
    if (!Array.isArray(parsed)) throw new OpenRepoError(500, `${file} is not a JSON array`);
    list = parsed;
  }
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify([...list, entry], null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * Opens one repo: { github: "owner/name" } clones to ~/<name> unless a clone of it is there, { root } takes a git repo
 * under home. Registers it in projects.json with the bus settings of defaults.json and switches its factory on.
 * A non-empty source.mission becomes MISSION.md when the repo has none.
 */
export async function openRepo(source: Json, { env = process.env, run = execRun }: { env?: NodeJS.ProcessEnv; run?: LandRun } = {}): Promise<Opened> {
  const defaults = autoDefaults(env);
  const text = typeof source?.mission === "string" ? source.mission.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim() : "";
  if (source?.mission !== undefined && typeof source.mission !== "string") throw new OpenRepoError(400, "mission is text");
  if (text.length > MISSION_TEXT_MAX) throw new OpenRepoError(400, `Keep the mission under ${MISSION_TEXT_MAX} characters`);
  if (!defaults) throw new OpenRepoError(409, "defaults.json is missing, so a new project has no bus settings");
  const taken = registered(env);
  let root: string;
  let cloned = false;
  if (typeof source?.github === "string") {
    const repo = source.github;
    if (!GITHUB_REPO.test(repo) || repo.split("/").some((part: string) => part === "." || part === "..")) throw new OpenRepoError(400, "Give the repo as owner/name");
    if (taken.origins.has(`github.com/${repo}`)) throw new OpenRepoError(409, `${repo} is already a project`);
    const existing = homeRepos(env).find((item) => githubRepo(item.origin) === repo);
    root = existing?.root ?? path.join(home(env), repo.split("/")[1]);
    if (!existing) {
      if (existsSync(root)) throw new OpenRepoError(409, `${root} exists and is not a clone of ${repo}`);
      const clone = await run("gh", ["repo", "clone", repo, root], { encoding: "utf8", env });
      if (clone.status !== 0) throw new OpenRepoError(502, `gh repo clone ${repo}: ${String(clone.stderr || "").trim().split("\n").at(-1) || `exit ${clone.status}`}`);
      cloned = true;
    }
  } else if (typeof source?.root === "string") {
    root = path.resolve(source.root);
    const inside = path.relative(home(env), root);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) throw new OpenRepoError(400, "Pick a folder inside the home folder");
    if (!isGitRoot(root)) throw new OpenRepoError(400, `${root} is not the top of a git repo`);
    const origin = originIdentity(root);
    if (taken.roots.has(root) || (origin && taken.origins.has(origin))) throw new OpenRepoError(409, `${root} is already a project`);
  } else throw new OpenRepoError(400, "Give github (owner/name) or root (a local folder)");
  const project = freeName(root, taken.names);
  const doc = { v: MISSION_VERSION, title: path.basename(root), mission: text, goals: [], rules: [] };
  if (text) {
    try { validateMission(doc); } catch (error) { throw new OpenRepoError(400, `The mission is invalid: ${(error as Error).message}`); }
    // A "## " line would start a section of MISSION.md; the text must read back as written.
    let readBack = "";
    try { readBack = parseMission(renderMission(doc)).mission; } catch { /* a section line in the text breaks the file */ }
    if (readBack !== text) throw new OpenRepoError(400, "Write the mission as plain paragraphs, without ## headings");
  }
  register(env, { root, project, ...Object.fromEntries(BUS_KEYS.filter((key) => defaults[key] !== undefined).map((key) => [key, defaults[key]])) });
  setFactoryOn({ stateDir: stateDir(env), project }, true);
  const mission = missionPath(root);
  const file = path.join(root, mission);
  const missionWritten = Boolean(text) && !existsSync(file);
  if (missionWritten) writeMission(file, doc);
  return { project, root, cloned, mission, missionExists: existsSync(file), missionWritten };
}
