// Runs a project's check commands on one commit in a new OpenShell sandbox (docs/threads.md "Compare attempts"). The
// commit is agent-written code: it reaches the sandbox as a git bundle and is never checked out or run on the host. The
// sandbox gets git, node and the operator's extra tools, and no login, bus token, git identity or host variable.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckRun } from "../web/lib/compare.ts";
import { PACKAGE_BINARIES, PACKAGE_HOSTS } from "./builder/policy.ts";
import { stripControl } from "./format.ts";
import { maskSecrets } from "./redact.ts";
import { destroySandbox, ensureSandbox, execArgv, listManagedSandboxes, must, oneLine, SANDBOX, sandboxLabels, uploadFile, whenSandboxReady, WORK } from "./sandbox.ts";
import { TOOL_ENV, uploadToolchain } from "./sandbox-tools.ts";

export type CheckLimits = { commandMs: number; attemptMs: number; graceMs: number };
export type CheckJob = {
  openshell: string; env: NodeJS.ProcessEnv; project: string; root: string; commit: string; commands: string[];
  /** Host secrets to mask, should one ever show in an output. */ seeds: string[];
  /** Told the new sandbox's name before it is created, and "" once it is deleted. */ onBox: (name: string) => void;
  onRun: (runs: CheckRun[]) => void; log: (line: string) => void; limits?: Partial<CheckLimits>;
};

const LIMITS: CheckLimits = { commandMs: 10 * 60_000, attemptMs: 30 * 60_000, graceMs: 30_000 };
// The last part of an output is kept: that is where a failing tool says what failed.
const OUTPUT_KEPT = 16 * 1024;
const OUTPUT_READ = 4 * OUTPUT_KEPT;
// $1 seconds, $2 the command, $3 the mark, $4 output bytes to read. The sandbox refuses a signal to a process group, so
// `timeout` stops only the shell: its children are found by the mark in their env, and a file as output lets none hold the exec open.
const RUN = `out=$(mktemp)
TEMMO_CHECK="$3" timeout --kill-after=5 "$1" sh -c "$2" >"$out" 2>&1 </dev/null
code=$?
if [ $code = 124 ] || [ $code = 137 ]; then
  for env in /proc/[0-9]*/environ; do
    if grep -qa "$3" "$env" 2>/dev/null; then pid=\${env#/proc/}; kill -9 "\${pid%/environ}" 2>/dev/null; fi
  done
fi
tail -c "$4" "$out"
rm -f "$out"
printf "\\n%s\\n" "$3"
exit $code`;
const BUNDLE = "attempt.bundle";
const INBOX = `${SANDBOX}/in`;
const HOME = `${SANDBOX}/home`;
const REPO = `${WORK}/repo`;
const REF = "refs/heads/attempt";
// No git setting, hook or template of the operator's applies while the bundle is made.
const PLAIN_GIT = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TEMPLATE_DIR: "" };
const CHECK_ENV = { ...TOOL_ENV, HOME, XDG_CONFIG_HOME: `${HOME}/.config`, TMPDIR: "/tmp", CI: "1" };
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** What a check sandbox may reach: the package registries, read only. Agent sandboxes also reach the bus, model hosts and the operator's own hosts. */
export function checkPolicy() {
  return {
    version: 1,
    filesystem_policy: { include_workdir: true, read_only: ["/usr", "/lib", "/bin", "/proc", "/dev/urandom", "/etc", "/var/log"], read_write: [SANDBOX, "/tmp", "/dev/null"] },
    landlock: { compatibility: "best_effort" },
    network_policies: { packages: {
      name: "packages", binaries: PACKAGE_BINARIES.map((path) => ({ path })),
      endpoints: PACKAGE_HOSTS.map((host) => ({ host, port: 443, protocol: "rest", access: "read-only", allow_encoded_slash: true })),
    } },
  };
}

/** Output as it is stored: no terminal codes or control characters, secrets masked, its last 16 KB. */
export function plainOutput(text: string, seeds: string[]): string {
  const clean = maskSecrets(stripControl(text.replace(ANSI, "").replace(/\r\n/g, "\n")), seeds).trim();
  return clean.length > OUTPUT_KEPT ? "[earlier output left out]\n" + clean.slice(-OUTPUT_KEPT) : clean;
}

type Exec = { code: number | null; output: string; cut: boolean; error?: string };

/** runTool with a cap on what it reads: a command that prints without end fills no memory. */
function runCapped(argv: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Exec> {
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let cut = false;
    const take = (text: string) => { output = (output + text).slice(-OUTPUT_READ); };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", take);
    const timer = setTimeout(() => {
      cut = true;
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.on("error", (error) => { clearTimeout(timer); done({ code: null, output, cut, error: error.message }); });
    child.on("close", (code) => { clearTimeout(timer); done({ code, output, cut }); });
  });
}

/** One command's result. The mark on the last line shows that the shell in the sandbox ran, so a gateway error is no failed check. */
export function readRun(command: string, { code, output, cut, error }: Exec, mark: string, limitMs: number, ms: number, seeds: string[]): CheckRun {
  const ran = output.includes(mark);
  const text = plainOutput(output.split(mark).join(""), seeds);
  const last = text.split("\n").at(-1) ?? "";
  const base = { command, code, output: text, ms };
  if (cut || (ran && ms >= limitMs && (code === 124 || code === 137))) return { ...base, result: "timed-out", reason: `Stopped after ${Math.round(limitMs / 1000)} seconds` };
  if (!ran || code === null) return { ...base, result: "could-not-run", reason: error || last || "The sandbox gave no answer" };
  if (code === 126 || code === 127) return { ...base, result: "could-not-run", reason: last || "Command not found" };
  return { ...base, result: code === 0 ? "passed" : "failed" };
}

/** The commit alone as a bundle file: none of the project's other branches, and no file of it on the host's disk. */
async function bundle(root: string, commit: string, dir: string, env: NodeJS.ProcessEnv): Promise<string> {
  const git = (...args: string[]) => must("git", args, { env: { ...env, ...PLAIN_GIT }, timeoutMs: 120_000, what: `git ${args[2] ?? args[0]}`, errorPrefix: "" });
  const bare = join(dir, "bare");
  const file = join(dir, BUNDLE);
  await git("init", "-q", "--bare", bare);
  await git("-C", bare, "fetch", "-q", "--no-tags", root, `${commit}:${REF}`);
  await git("-C", bare, "bundle", "create", "-q", file, REF);
  return file;
}

/** Runs the commands in order in a sandbox made for them and deleted after them; throws only when the sandbox could not be made ready. */
export async function runChecks(job: CheckJob): Promise<CheckRun[]> {
  const { openshell, env, project, commit, commands, seeds, log } = job;
  const limits = { ...LIMITS, ...job.limits };
  const name = "c-" + randomBytes(6).toString("hex");
  const dir = mkdtempSync(join(tmpdir(), "temmo-check-"));
  const setup = (command: string[]) => must(openshell, execArgv({ openshell, sandbox: name, env: CHECK_ENV, command }).slice(1), { env, what: "sandbox exec" });
  job.onBox(name);
  try {
    const file = await bundle(job.root, commit, dir, env);
    const policy = join(dir, "policy.yaml");
    writeFileSync(policy, JSON.stringify(checkPolicy(), null, 2) + "\n", { mode: 0o600 });
    await ensureSandbox({ openshell, env, name, policy, labels: sandboxLabels({ project, kind: "check", owner: name }) });
    await whenSandboxReady(() => uploadToolchain({ openshell, env, sandbox: name, label: `checks ${name}`, log }));
    await uploadFile({ openshell, env, sandbox: name, local: file, remoteDir: INBOX });
    await setup(["mkdir", "-p", HOME, WORK]);
    await setup(["git", "clone", "-q", "--branch", "attempt", `${INBOX}/${BUNDLE}`, REPO]);
    const head = (await setup(["git", "-C", REPO, "rev-parse", "HEAD"])).stdout.trim();
    if (head !== commit) throw new Error("the sandbox did not get the attempt's commit");

    const runs: CheckRun[] = [];
    const ends = Date.now() + limits.attemptMs;
    let lost = "";
    for (const command of commands) {
      const limitMs = Math.min(limits.commandMs, ends - Date.now());
      if (lost || limitMs < 1000) runs.push({ command, result: "could-not-run", code: null, reason: lost || "The time for all checks was used up", output: "", ms: 0 });
      else {
        const mark = `temmo-check-${randomBytes(8).toString("hex")}`;
        const started = Date.now();
        const argv = execArgv({ openshell, sandbox: name, workdir: REPO, env: CHECK_ENV, command: ["sh", "-c", RUN, "sh", String(Math.ceil(limitMs / 1000)), command, mark, String(OUTPUT_READ)] });
        const ran = await runCapped(argv, env, limitMs + limits.graceMs);
        if (ran.cut) lost = "The command before it did not stop";
        runs.push(readRun(command, ran, mark, limitMs, Date.now() - started, seeds));
      }
      job.onRun(runs);
    }
    return runs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (await deleteCheckSandbox({ openshell, env, project, name, log })) job.onBox("");
  }
}

/** Deletes one check sandbox by its name, and only when its labels say it is this project's check sandbox of that name. */
export async function deleteCheckSandbox({ openshell, env, project, name, log }: Pick<CheckJob, "openshell" | "env" | "project" | "log"> & { name: string }): Promise<boolean> {
  try {
    const own = (await listManagedSandboxes({ openshell, env, project, kind: "check", owner: name })).some((sandbox) => sandbox.name === name);
    if (!own) return true;
    const out = await destroySandbox({ openshell, env, name });
    if (!out.ok) throw new Error(out.detail);
    return true;
  } catch (error) {
    log(`checks ${name}: could not delete the sandbox: ${oneLine((error as Error).message)}`);
    return false;
  }
}
