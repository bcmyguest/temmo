/** The basic checks: the Node version, the config, the projects, and the running-versus-installed version. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { configDir, listProjects } from "../config.ts";
import { appCli, appDir, NPM_LOCK } from "../npm-app.ts";
import { readJson } from "../store.ts";
import type { DoctorCheck } from "./types.ts";

// Projects named on the line; the count covers the rest.
const SHOWN = 5;

const major = (v: string) => Number(v.split(".")[0]);

/** Node against package.json engines.node; an engines field doctor cannot read passes with a note. */
export const checkNode: DoctorCheck = ({ root }) => {
  const engines = readJson<{ engines?: { node?: string } }>(path.join(root, "package.json"))?.engines?.node || "";
  const want = engines.match(/>=\s*v?(\d+)/)?.[1];
  const have = process.versions.node;
  if (!want) return { part: "node", status: "ok", found: `v${have}, engines.node says "${engines || "nothing"}"` };
  return major(have) >= Number(want)
    ? { part: "node", status: "ok", found: `v${have} satisfies ${engines}` }
    : { part: "node", status: "fail", found: `v${have} is below ${engines}`, fix: "install a newer Node" };
};

/** defaults.json in the config dir: found and readable, absent, or broken. */
export const checkConfig: DoctorCheck = ({ env }) => {
  const file = path.join(configDir(env), "defaults.json");
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch {
    return { part: "config", status: "warn", found: `no ${file}`, fix: "temmo setup" };
  }
  try { JSON.parse(text); } catch {
    return { part: "config", status: "fail", found: `${file} is not valid JSON`, fix: "fix or remove it, then temmo setup" };
  }
  return { part: "config", status: "ok", found: file };
};

/** The projects temmo knows: at least one entry, or a note that setup has not recorded any. */
export const checkProjects: DoctorCheck = ({ env }) => {
  const projects = listProjects(env);
  return projects.length
    ? { part: "projects", status: "ok", found: `${projects.length}: ${projects.slice(0, SHOWN).map((p) => p.project).join(", ")}${projects.length > SHOWN ? ", …" : ""}` }
    : { part: "projects", status: "warn", found: "no projects recorded", fix: "start an agent in a git repo; the repo then joins by itself" };
};

/** The running copy against the app temmo setup installed; appCli's note carries both findings. */
export const checkVersion: DoctorCheck = ({ root, home }) => {
  if (path.resolve(root) === path.resolve(appDir(home))) return { part: "version", status: "ok", found: `${readJson<{ version?: string }>(path.join(root, "package.json"))?.version}, the app setup installed` };
  if (!existsSync(path.join(root, NPM_LOCK))) return { part: "version", status: "ok", found: "dev checkout, no installed app to compare" };
  const note = appCli(root, home).note;
  return note
    ? { part: "version", status: "warn", found: note.replace(/^temmo: /, ""), fix: "temmo setup" }
    : { part: "version", status: "ok", found: "running copy matches the installed app" };
};
