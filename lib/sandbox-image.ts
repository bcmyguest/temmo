// Per-repo sandbox images: a repo's committed .harness/sandbox.Dockerfile, built on the host and passed to `sandbox create --from`.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Env, Run, RunOptions } from "./sandbox.ts";
import { vmConfigDir, vmSandboxes } from "./sandbox-driver.ts";

export type RunFn = (bin: string, args: string[], options?: RunOptions) => Promise<Run>;

export const SANDBOX_DOCKERFILE = ".harness/sandbox.Dockerfile";
// Sessions read the Dockerfile at the project's base ref, so a lane cannot change its own image mid-run.
export const DEFAULT_IMAGE_REF = "origin/main";
export const IMAGE_BUILD_TIMEOUT_MS = 15 * 60_000;
const TAIL_LINES = 20;
const GIT_TIMEOUT_MS = 30_000;
const INSPECT_TIMEOUT_MS = 30_000;
// One build per tag at a time: a second create for the same tag waits on the first build.
const inFlight = new Map<string, Promise<void>>();

/** The local tag for a project's Dockerfile on a base: localhost/temmo-sandbox-<project>:<first 12 hex of sha1(base, bytes)>. */
export function sandboxImageTag(project: string, dockerfile: string, base = ""): string {
  const slug = project.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "") || "project";
  return `localhost/temmo-sandbox-${slug}:${createHash("sha1").update(base ? `${base}\n${dockerfile}` : dockerfile).digest("hex").slice(0, 12)}`;
}

/** `default_image` of the driver in use, from its gateway's config; "" when the file or key is missing. */
export function gatewayDefaultImage(env: Env = process.env): string {
  const configHome = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  const vm = vmSandboxes(env);
  const config = join(vm ? vmConfigDir(configHome) : join(configHome, "openshell"), "gateway.toml");
  const driver = `openshell.drivers.${vm ? "vm" : "docker"}`;
  let text = "";
  try { text = readFileSync(config, "utf8"); } catch { return ""; }
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) { section = header[1].trim(); continue; }
    const value = section === driver && /^default_image\s*=\s*["'](.*)["']$/.exec(line);
    if (value) return value[1];
  }
  return "";
}

/** The last lines of a failed build's output. */
function tail(out: Run): string {
  return `${out.stdout}\n${out.stderr}`.trim().split("\n").slice(-TAIL_LINES).join("\n");
}

/** Builds the tag from the Dockerfile on stdin (no build context), unless docker already has it. */
async function buildOnce({ run, env, docker, tag, base, dockerfile, source }: { run: RunFn; env: Env; docker: string; tag: string; base: string; dockerfile: string; source: string }): Promise<void> {
  if ((await run(docker, ["image", "inspect", tag], { env, timeoutMs: INSPECT_TIMEOUT_MS })).code === 0) return;
  const out = await run(docker, ["build", "--tag", tag, ...(base ? ["--build-arg", `BASE=${base}`] : []), "-"], { env, timeoutMs: IMAGE_BUILD_TIMEOUT_MS, stdin: dockerfile });
  if (out.code !== 0) throw new Error(`sandbox image build failed for ${source} (${out.code === null ? "timed out or did not start" : `exit ${out.code}`}):\n${tail(out)}`);
}

/**
 * The `--from <tag>` args for a project's sandbox create: [] when root holds no .harness/sandbox.Dockerfile at ref, else the
 * built image's tag. Throws on a failed build, naming the Dockerfile and the build's last lines.
 */
export async function sandboxFromArgs({ run, env = process.env, project, root, ref = DEFAULT_IMAGE_REF }: { run: RunFn; env?: Env; project: string; root: string; ref?: string }): Promise<string[]> {
  if (!root || !project) return [];
  const shown = await run("git", ["-C", root, "show", `${ref}:${SANDBOX_DOCKERFILE}`], { env, timeoutMs: GIT_TIMEOUT_MS });
  if (shown.code !== 0 || !shown.stdout.trim()) return [];
  // The base is part of the tag, so a new gateway default image rebuilds every repo image on its next create.
  const base = gatewayDefaultImage(env);
  const tag = sandboxImageTag(project, shown.stdout, base);
  let build = inFlight.get(tag);
  if (!build) {
    const docker = env.TEMMO_DOCKER_BIN || "docker";
    build = buildOnce({ run, env, docker, tag, base, dockerfile: shown.stdout, source: `${join(root, SANDBOX_DOCKERFILE)} at ${ref}` })
      .finally(() => inFlight.delete(tag));
    inFlight.set(tag, build);
  }
  await build;
  return ["--from", tag];
}
