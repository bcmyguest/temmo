// Puts what a session needs into its sandbox: the harness binary and the worktree's node_modules.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { DEPS, uploadFile, uploadTree, whenSandboxReady } from "./sandbox.ts";
import type { Env, Run } from "./sandbox.ts";

type Exec = (name: string, command: string[]) => Promise<Run>;

const real = (file: string) => { try { return realpathSync(file); } catch { return ""; } };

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
