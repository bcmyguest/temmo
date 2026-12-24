// Which sandbox a session runs in. The sessions of one harness share a sandbox per project; a session that continues
// another one's work gets a box of its own, because the shared one may be the sandbox that died. Its worktree folder
// name carries the box key, so every caller that knows the folder finds the same sandbox, also after a runner restart.
import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { harnessSandboxName, teamSandboxName } from "./sandbox.ts";

const BOX = /-box-([0-9a-f]{8})$/;

/** The folder-name suffix that gives a new worktree a sandbox of its own. */
export const newBoxSuffix = (): string => `-box-${randomBytes(4).toString("hex")}`;

/** The box key in a worktree's folder name; "" for a session in the shared sandbox. */
export const boxOf = (cwd: string | undefined): string => BOX.exec(basename(cwd ?? ""))?.[1] ?? "";

/** What a sandbox name is computed from: the project, or project/box. Runner policy refreshes name a box by it too. */
export function boxKey(project: string, cwd?: string): string {
  const box = boxOf(cwd);
  return box ? `${project}/${box}` : project;
}

/** The sandbox a harness's session in this worktree runs in. */
export const boxName = (harness: string, project: string, cwd?: string): string => harnessSandboxName(harness, boxKey(project, cwd));

/** The owner label of that sandbox: a box goes with its own last claim and never takes the shared sandbox along. */
export function boxOwner(harness: string, project: string, cwd?: string): string {
  const box = boxOf(cwd);
  return box ? `${harness}-box-${box}` : `${harness}-${project}`;
}

/** The sandbox a session's record names: a Cursor team role's team sandbox, else its box or the shared one. */
export function sessionSandbox({ harness, project, patternRun, cwd }: { harness: string; project: string; patternRun?: string; cwd?: string }): string {
  return harness === "cursor" && patternRun ? teamSandboxName(project, patternRun) : boxName(harness, project, cwd);
}
