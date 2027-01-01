/** The tool checks: git, gh, and at least one agent CLI on PATH. */
import { hasLogin, loginNeed } from "../agent-login.ts";
import { foreignCursor } from "../cursor-install.ts";
import { HARNESSES, installedHarness } from "../setup.ts";
import type { DoctorCheck } from "./types.ts";

/** git: temmo needs it, so its absence fails. */
export const checkGit: DoctorCheck = ({ env, which }) => {
  const bin = which("git", env);
  return bin
    ? { part: "git", status: "ok", found: bin }
    : { part: "git", status: "fail", found: "git is not on PATH", fix: "install git" };
};

/** gh: optional; warns when absent or not signed in. */
export const checkGh: DoctorCheck = ({ env, run, which }) => {
  const bin = which("gh", env);
  if (!bin) return { part: "gh", status: "warn", found: "gh is not on PATH (optional)", fix: "install gh and run: gh auth login" };
  const r = run("gh", ["auth", "status"]);
  if (r.stderr.includes("ETIMEDOUT")) return { part: "gh", status: "warn", found: "gh auth status gave no answer in time", fix: "gh auth status" };
  return r.code === 0
    ? { part: "gh", status: "ok", found: "signed in" }
    : { part: "gh", status: "warn", found: "not signed in", fix: "gh auth login" };
};

/** The agent CLIs setup can install plugins for; warns when none is on PATH or one is signed out. */
export const checkHarnesses: DoctorCheck = async ({ env, which }) => {
  const found = HARNESSES.filter((h) => installedHarness(h, env, which)).map((h) => h.peer);
  const foreign = found.includes("cursor") ? "" : foreignCursor(which("cursor-agent", env));
  if (foreign) return { part: "agents", status: "warn", found: [...found, foreign].join(", "), fix: "install the Cursor CLI (https://cursor.com/install), then temmo setup" };
  const logins = await Promise.all(found.map((peer) => hasLogin(peer, env)));
  const out = found.filter((_, i) => logins[i] === false);
  if (out.length) return { part: "agents", status: "warn", found: found.map((peer) => (out.includes(peer) ? `${peer} (not signed in)` : peer)).join(", "), fix: out.map((peer) => loginNeed(peer, { env }).command).join("; ") };
  return found.length
    ? { part: "agents", status: "ok", found: found.join(", ") }
    : { part: "agents", status: "warn", found: "no agent CLI on PATH (claude, codex, agent, opencode, pi)", fix: "install one of claude, codex, agent (Cursor), opencode, then temmo setup" };
};
