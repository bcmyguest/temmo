// `temmo land request|finish <branch>` on any agent checkout; `temmo deploy` on the host: main, or any tree with --from.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { broadcastTopic, stateDir } from "./config.ts";
import { serviceControlRefusal } from "./agent-guard.ts";
import { checkoutBranch, deployCache, deployLink, dbosVersion, dirty, holdTurns, inFlight, installUnits, pointLink, readLink, releaseTurns, resolveSource, unitsInstalled } from "./deploy-tree.ts";
import { AUTO_DEPLOY_TIMEOUT_MS, HOST_CHECKOUT, deployHost, execRun, finishBranch, mergeNode, npmCommand, readLastDeploy, requestLand, restartServices, writeLastDeploy } from "./land.ts";
import { operatorConfigs } from "./mode.ts";
import { installedServices } from "./names.ts";
import { pluginUpdateCommands, refreshPluginCopies } from "./plugin-copy.ts";
import { refreshCursorPlugin } from "./install-cursor.ts";
import { publish } from "./messaging.ts";
import { withLock } from "./state.ts";
import { openTasks } from "./tasks.ts";
import { passJs } from "./surfaces/types.ts";
import type { Cfg } from "./messaging.ts";

type Writer = { write: (chunk: string) => void };
type Run = typeof execRun;
type Publish = (line: string, env: NodeJS.ProcessEnv) => Promise<void>;
type DeployResult = { status: string; line?: string; to?: string; tree?: string; ref?: string; sha?: string; deferredSince?: string; drainingSince?: string; failedSha?: string };
type LandCfg = { project?: string; peer?: string; session?: string };
type InFlight = (env: NodeJS.ProcessEnv) => Promise<string[]>;
/** The runner's turn hold, injected so tests can fake the socket. */
type Drain = { hold: (env: NodeJS.ProcessEnv, ttlMs: number) => Promise<boolean>; release: (env: NodeJS.ProcessEnv) => Promise<void> };
type DrainState = { holding: boolean };

// Auto-deploy on a busy runner (docs/deploy-drain.md): wait up to DEFER_MAX_MS for no turn in flight, then hold new
// turns and wait for the running ones to end. A drain tick waits up to DRAIN_WAIT_MS; the hold is a lease of
// DRAIN_HOLD_MS renewed on every poll, so a deploy that dies lets the runner admit turns again.
export const DEFER_MAX_MS = 10 * 60_000;
export const DRAIN_WAIT_MS = 8 * 60_000;
export const DRAIN_HOLD_MS = 15 * 60_000;
const DRAIN_POLL_MS = 5000;

const LAND_USAGE = `Usage: temmo land request <branch> [--proof <file>] [--title "<text>"] [--description <file>]
Pushes <branch> (never main) and opens its PR into main, or reuses the open one. Prints the PR URL.
Without flags the title and body come from the commits. --proof adds the commits and proof to the body;
--title and --description let the author choose the PR title and body (write them; do not settle for the log).
Usage: temmo land finish <branch> [--proof <file>] [--title "<text>"] [--description <file>] [--landing pr|packet|branch] [--task <id>]
The default is a draft PR with the proof in its body when origin is GitHub and gh is signed in, else a
review packet on the project's task board; never pushes main.
`;
const DEPLOY_USAGE = `Usage: temmo deploy [--if-moved] [--force]
       temmo deploy --main [--force]
       temmo deploy --from <worktree-path|branch> [--allow-dirty] [--force]
       temmo deploy --install-units
Runs on the PM host (Linux, systemd user units). Plain deploy uses ${HOST_CHECKOUT}: refuses a dirty checkout or one
not on main, pulls --ff-only, and when HEAD moved runs npm ci --include=dev and npm run build. Every deploy then
points the deploy link at the tree, restarts temmo-ui once, verifies it, publishes one result line to the operator
channel, and restarts temmo-bus and temmo-runner once and checks each answers. A failed check returns to the last good
tree and publishes the failing sha and reason (docs/phone-ui.md#rollback).
--if-moved   do nothing unless origin/main differs from the last deployed main (the auto-deploy schedule uses it);
             with turns in flight it defers up to 10 minutes, then holds new turns until the running ones end
             (docs/deploy-drain.md). Prints unchanged: | deferred: | deferred: draining, | deployed ...
--from       deploy a worktree (a path starting with /, ./ or ../) or a branch, checked out detached under
             ~/.cache/temmo-deploy/<branch>; plain deploys and --if-moved hold until --main
--main       return the services to ${HOST_CHECKOUT} on main
--allow-dirty  deploy a --from tree with tracked changes
--force      restart despite in-flight runner turns or a DBOS app-version change
--install-units  one-time: write deploy-tree.conf drop-ins so the units run through the deploy link, then daemon-reload
Prints: deployed <old>..<new> | deployed <ref> <sha> | skipped: <reason> | failed: <reason>
`;
const DEPLOY_OPTIONS = {
  from: { type: "string" }, main: { type: "boolean" }, "if-moved": { type: "boolean" }, force: { type: "boolean" },
  "allow-dirty": { type: "boolean" }, "install-units": { type: "boolean" }, help: { type: "boolean" },
} as const;
// The UI restarts in-process before its verify; the bus and runner restart last, in a transient unit.
const SHORT = 12;

const lastLine = (text = "") => text.trim().split("\n").pop() ?? "";
const skipped = (reason: string): DeployResult => ({ status: "skipped", line: `skipped: ${reason}` });
const failed = (reason: string): DeployResult => ({ status: "failed", line: `failed: ${reason}` });

// A deploy whose checks fail returns to the last good tree (docs/phone-ui.md#rollback): the link points back, the
// services restart once, and the operator hears the failing sha and reason. prior is the link and record before this deploy.
type Prior = { link: string | null; last: ReturnType<typeof readLastDeploy> };
const SHA_FULL = /^[0-9a-f]{40}$/;
const short = (sha = ""): string => sha.slice(0, SHORT);

// Runs deploy/verify-services.mjs from the tree: each of the bus and runner must answer within its deadline.
async function verifyServices(run: Run, nodePath: string, env: NodeJS.ProcessEnv, tree: string): Promise<string | null> {
  const check = await run(nodePath, [join(tree, "deploy", "verify-services.mjs")], { cwd: tree, env, encoding: "utf8" });
  if (check.status === 0) return null;
  return lastLine(check.stdout) || lastLine(check.stderr) || `verify-services exited ${check.status}`;
}

type GoodTree = { tree: string; ref: string; sha: string };
type Rollback = { line: string; tree?: string; ref?: string; sha?: string };
// The last good tree is prior.link when that is not the host checkout (a --from tree, or an earlier rollback): it is built already.
// The host checkout has moved on, so the last shipped main is rebuilt in a detached worktree of its own.
async function rollBack({ env, run, hostCheckout, nodePath, npm, prior, failedTree, failedSha, reason }: {
  env: NodeJS.ProcessEnv; run: Run; hostCheckout: string; nodePath: string; npm?: string[]; prior: Prior; failedTree: string; failedSha: string; reason: string;
}): Promise<Rollback> {
  let pointed: string | undefined;
  try {
    // A link on the failed tree itself (a --from redeploy rebuilt that path or branch in place) is not a good tree: rebuild.
    const rebuiltInPlace = prior.link === failedTree;
    let target: GoodTree;
    if (prior.link && prior.link !== hostCheckout && !rebuiltInPlace) {
      target = { tree: prior.link, ref: prior.last?.ref ?? "main", sha: prior.last?.sha ?? prior.last?.deployed };
    } else {
      const sameBranch = rebuiltInPlace && prior.link !== hostCheckout;
      const good = sameBranch ? prior.last?.sha : prior.last?.deployed;
      if (typeof good !== "string" || !SHA_FULL.test(good)) throw new Error("no last good main to return to");
      const dir = join(deployCache(env), "last-good");
      const checkout = existsSync(dir)
        ? await run("git", ["checkout", "--detach", good], { cwd: dir, encoding: "utf8" })
        : await run("git", ["worktree", "add", "--detach", dir, good], { cwd: hostCheckout, encoding: "utf8" });
      if (checkout.status !== 0) throw new Error(`git: ${lastLine(checkout.stderr) || `exit ${checkout.status}`}`);
      const [npmFile, ...npmArgs] = npm ?? npmCommand(mergeNode(nodePath, dir, env), env.PATH);
      const npmRun = (argv: string[]) => run(npmFile, [...npmArgs, ...argv], { cwd: dir, env, encoding: "utf8" });
      const ci = await npmRun(["ci", "--include=dev"]);
      if (ci.status !== 0) throw new Error(`npm ci --include=dev exited ${ci.status}`);
      const build = await npmRun(["run", "build"]);
      if (build.status !== 0) throw new Error(`UI build exited ${build.status}`);
      target = { tree: dir, ref: sameBranch ? prior.last?.ref ?? "main" : "main", sha: good };
    }
    pointLink(env, target.tree);
    pointed = target.tree;
    await run("systemctl", ["--user", "restart", `${installedServices(env, ["ui"])[0]}.service`], { encoding: "utf8" });
    const restart = await restartServices({ run, wait: true, services: installedServices(env, ["bus", "runner"]) });
    if (restart.status !== 0) throw new Error(`restart failed: ${lastLine(restart.stderr) || `exit ${restart.status}`}`);
    return { ...target, line: `failed: ${reason} at ${short(failedSha)}; rolled back to ${short(target.sha)}` };
  } catch (error) {
    const why = (error as Error).message.split("\n")[0];
    return { line: `failed: ${reason} at ${short(failedSha)}; rollback failed: ${why}`, ...(pointed ? { tree: pointed } : {}) };
  }
}

// The operator channel: one line per operator config on its broadcast topic.
async function publishToOperators(line: string, env: NodeJS.ProcessEnv): Promise<void> {
  // operatorConfigs keeps only enabled configs.
  const configs: Cfg[] = passJs(operatorConfigs(env));
  await Promise.all(configs.map((cfg) =>
    publish(cfg, broadcastTopic(cfg.project), line, { title: "temmo: deploy" })));
}

// Reads `land` flags (--proof, --title, --description plus any extra allowed flags); null on an unknown flag or a missing value.
function landFlags(rest: string[], extra: string[] = []): Record<string, string> | null {
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i];
    const value = rest[++i];
    if (value === undefined || !["--proof", "--title", "--description", ...extra].includes(name)) return null;
    flags[name.slice(2)] = value;
  }
  return flags;
}

export async function land(args: string[], { out, err, run = execRun, cwd = process.cwd(), env = process.env, cfg = {} }: {
  env?: NodeJS.ProcessEnv; out: Writer; err: Writer; run?: Run; cwd?: string; cfg?: LandCfg;
}): Promise<number> {
  if (args.length === 0 || args[0] === "help" || args.includes("--help")) {
    out.write(LAND_USAGE);
    return 0;
  }
  const [action, branch, ...rest] = args;
  if (action === "request") {
    const flags = branch ? landFlags(rest) : null;
    if (!branch || flags === null) {
      err.write(LAND_USAGE);
      return 1;
    }
    try {
      const proof = flags.proof === undefined ? undefined : readFileSync(flags.proof, "utf8");
      const description = flags.description === undefined ? undefined : readFileSync(flags.description, "utf8");
      const { url } = await requestLand(branch, { run, cwd, ...(proof !== undefined ? { proof } : {}), ...(flags.title ? { title: flags.title } : {}), ...(description !== undefined ? { description } : {}) });
      out.write(`${url}\n`);
      return 0;
    } catch (error) {
      err.write(`temmo: land: ${(error as Error).message}\n`);
      return 1;
    }
  }
  const flags = action === "finish" && branch ? landFlags(rest, ["--landing", "--task"]) : null;
  if (!flags) {
    err.write(LAND_USAGE);
    return 1;
  }
  const { proof: proofFile, landing, task, title, description: descriptionFile } = flags;
  if (!proofFile && landing !== "branch") {
    err.write("temmo: land: finish needs --proof <file> unless --landing branch\n");
    return 1;
  }
  try {
    const proof = proofFile ? readFileSync(proofFile, "utf8") : "";
    const description = descriptionFile ? readFileSync(descriptionFile, "utf8") : undefined;
    const by = cfg.peer && cfg.session ? `${cfg.peer}#${cfg.session}` : cfg.peer || "cli";
    // The store opens only when the packet path uses it; without a project that path refuses.
    const noBoard = () => { throw new Error("the packet landing needs a project task board: set TEMMO_PROJECT or pass --landing pr|branch"); };
    const tasks = cfg.project ? openTasks(cfg.project, env) : { add: noBoard, submitReview: noBoard };
    const result = await finishBranch(branch, passJs({ run, cwd, proof, tasks, by, ...(landing ? { landing } : {}), ...(task ? { task } : {}), ...(title ? { title } : {}), ...(description !== undefined ? { description } : {}) }));
    if (result.landing === "pr") out.write(`pr: ${result.url}${result.created ? "" : " (existing)"}\n`);
    else if (result.landing === "packet") out.write(`packet: task ${result.task}\n`);
    else out.write(`branch: pushed ${result.branch}\n`);
    return 0;
  } catch (error) {
    err.write(`temmo: land: ${(error as Error).message}\n`);
    return 1;
  }
}

type Flags = { from?: string; main?: boolean; "if-moved"?: boolean; force?: boolean; "allow-dirty"?: boolean; "install-units"?: boolean; help?: boolean };

// Flags on success; on a refusal, message is the parseArgs text to print before the usage, absent for a rejected combination.
type DeployParse = { flags: Flags | null; message?: string };

function parseDeploy(args: string[]): DeployParse {
  let flags: Flags;
  try {
    const parsed = parseArgs({ args, options: DEPLOY_OPTIONS, strict: true, allowPositionals: true });
    if (parsed.positionals.length && !(parsed.positionals.length === 1 && parsed.positionals[0] === "help")) return { flags: null };
    flags = { ...parsed.values, ...(parsed.positionals[0] === "help" ? { help: true } : {}) };
  } catch (error) {
    return { flags: null, message: (error as Error).message };
  }
  const modes = [flags.from !== undefined, Boolean(flags.main), Boolean(flags["install-units"])].filter(Boolean).length;
  if (modes > 1 || (flags["if-moved"] && (flags.from !== undefined || flags.main))) return { flags: null };
  if (flags["install-units"] && (flags.force || flags["allow-dirty"] || flags["if-moved"])) return { flags: null };
  if (flags["allow-dirty"] && flags.from === undefined) return { flags: null };
  return { flags };
}

export async function deploy(args: string[], {
  env = process.env, out, err, run = execRun, hostCheckout = HOST_CHECKOUT, npm, nodePath = process.execPath,
  publish: send = publishToOperators, cwd = process.cwd(), inflight = inFlight,
  drain = { hold: holdTurns, release: releaseTurns }, now = Date.now, wait = async (ms: number): Promise<void> => { await delay(ms); },
}: {
  env?: NodeJS.ProcessEnv; out: Writer; err: Writer; run?: Run; hostCheckout?: string; npm?: string[]; nodePath?: string;
  publish?: Publish; cwd?: string; inflight?: InFlight; drain?: Drain; now?: () => number; wait?: (ms: number) => Promise<void>;
}): Promise<number> {
  const { flags, message } = parseDeploy(args);
  if (flags?.help) {
    out.write(DEPLOY_USAGE);
    return 0;
  }
  const refused = serviceControlRefusal(env);
  if (refused) {
    err.write(`temmo: deploy: ${refused}\n`);
    return 1;
  }
  if (!flags) {
    if (message) err.write(`temmo: deploy: ${message}\n`);
    err.write(DEPLOY_USAGE);
    return 1;
  }
  if (flags["install-units"]) {
    try {
      const services = installedServices(env);
      for (const path of await installUnits({ env, hostCheckout, run, services })) out.write(`wrote ${path}\n`);
      out.write(`run once: systemctl --user restart ${services.join(" ")}\n`);
      return 0;
    } catch (error) {
      err.write(`temmo: deploy: ${(error as Error).message}\n`);
      return 1;
    }
  }
  if (flags.from !== undefined && !unitsInstalled(env, installedServices(env))) {
    err.write(`temmo: deploy: the units do not run through ${deployLink(env)}; run temmo deploy --install-units once\n`);
    return 1;
  }
  // One deploy at a time: a second run (the timer while a deploy is slow) reports and leaves.
  // The lock records its owner pid, so a lock left by a crash is taken over; staleMs covers a full deploy.
  const drained: DrainState = { holding: false };
  let prior: Prior = { link: null, last: null };
  const locked = await withLock(join(stateDir(env), "deploy"), async (): Promise<DeployResult> => {
    prior = { link: readLink(env), last: readLastDeploy(env) };
    try {
      return await deployTree(flags, { env, run, hostCheckout, npm, nodePath, cwd, inflight, drain, drained, now, wait, prior });
    } catch (error) {
      return failed((error as Error).message.split("\n")[0]);
    }
  }, { waitMs: 0, staleMs: AUTO_DEPLOY_TIMEOUT_MS });
  if (!locked.locked) {
    out.write("skipped: another deploy is running\n");
    return 0;
  }
  const result = locked.value;
  // A hold stays on only while a drain is still waiting, or for the restart that ends it; anything else lifts it.
  const keepHold = result.status === "deployed" || (result.status === "deferred" && Boolean(result.drainingSince));
  if (drained.holding && !keepHold) await drain.release(env);
  if (result.status === "unchanged") {
    if (result.line) out.write(`${result.line}\n`);
    return 0;
  }
  out.write(`${result.line}\n`);
  // A repeated skip (same reason as the last recorded result) stays off the operator channel; so does a deferral
  // that only changed its turn count, so the operator hears once when it defers and once when it starts draining.
  const last = readLastDeploy(env);
  const repeat = (result.status === "skipped" && last?.status === "skipped" && last.line === result.line)
    || (result.status === "deferred" && last?.status === "deferred" && Boolean(result.drainingSince) === Boolean(last.drainingSince));
  if (!repeat) await send(result.line ?? "", env).catch((error: Error) => err.write(`temmo: deploy: publish failed: ${error.message}\n`));
  // deployed is the main commit last shipped; a skip, a failure or another tree carries it over.
  const shipped = result.status === "deployed" && result.ref === "main" ? result.to : last?.deployed;
  // ref, tree and sha follow the link: set by the deploy that pointed it, else carried over.
  const live = result.tree ? { ref: result.ref, tree: result.tree, sha: result.sha } : { ref: last?.ref, tree: last?.tree, sha: last?.sha };
  const at = new Date(now()).toISOString();
  const deferral = result.status === "deferred"
    ? { deferredSince: result.deferredSince, ...(result.drainingSince ? { drainingSince: result.drainingSince } : {}) } : {};
  // restartAt lets the restarted runner log "restarted at <sha>" (restartNote in lib/land.ts).
  const restarting = result.status === "deployed" ? { restartAt: at } : {};
  // A failed sha stays recorded until a deploy ships a different main (deployHost refuses it again until then).
  const failedSha = result.failedSha ?? (result.status === "deployed" ? undefined : last?.failedSha);
  writeLastDeploy(env, {
    at, status: result.status, line: result.line, by: flags["if-moved"] ? "auto-deploy" : "deploy", ...(shipped ? { deployed: shipped } : {}), ...(failedSha ? { failedSha } : {}),
    ...(live.ref ? live : {}), ...deferral, ...restarting,
  });
  if (result.status === "failed") return 1;
  if (result.status !== "deployed") return 0;
  // Last: the restart stops the runner, so everything else is recorded first.
  // The UI restarted with the build; the bus and runner restart once here, under whichever names are installed.
  // Each must answer once the restart job ends; a failure of either returns the services to the last good tree.
  const restart = await restartServices({ run, wait: true, services: installedServices(env, ["bus", "runner"]) });
  const reason = restart.status !== 0
    ? `restart failed: ${lastLine(restart.stderr) || `exit ${restart.status}`}`
    : await verifyServices(run, nodePath, env, result.tree ?? hostCheckout);
  if (!reason) return 0;
  if (drained.holding) await drain.release(env);
  const back = await rollBack({ env, run, hostCheckout, nodePath, npm, prior, failedTree: result.tree ?? hostCheckout, failedSha: result.sha ?? result.to ?? "", reason });
  const rolledTo = back.tree ? { ref: back.ref, tree: back.tree, sha: back.sha } : { ref: result.ref, tree: result.tree, sha: result.sha };
  writeLastDeploy(env, {
    at: new Date(now()).toISOString(), status: "failed", line: back.line, by: flags["if-moved"] ? "auto-deploy" : "deploy",
    ...(prior.last?.deployed ? { deployed: prior.last.deployed } : {}), failedSha: result.sha ?? result.to, ...(rolledTo.ref ? rolledTo : {}),
  });
  await send(back.line, env).catch((error: Error) => err.write(`temmo: deploy: publish failed: ${error.message}\n`));
  err.write(`${back.line}\n`);
  return 1;
}

/** Builds the chosen tree, then points the link at it, restarts the UI once and verifies it. */
async function deployTree(flags: Flags, { env, run, hostCheckout, npm, nodePath, cwd, inflight, drain, drained, now, wait, prior }: {
  env: NodeJS.ProcessEnv; run: Run; hostCheckout: string; npm?: string[]; nodePath: string; cwd: string; inflight: InFlight;
  drain: Drain; drained: DrainState; now: () => number; wait: (ms: number) => Promise<void>; prior: Prior;
}): Promise<DeployResult> {
  const linked = readLink(env);
  const last = readLastDeploy(env);
  // A link on another tree holds auto deploy until --main. The last good tree a rollback leaves is ref main, so it does not hold.
  const elsewhere = linked !== null && linked !== hostCheckout;
  const held = elsewhere && last?.ref !== "main";
  if (held && flags.from === undefined && !flags.main) {
    if (flags["if-moved"]) return { status: "unchanged" };
    return skipped(`${last?.ref ?? linked} is deployed; run temmo deploy --main to return`);
  }
  // Read before any checkout: the version the running services use.
  const runningDbos = dbosVersion(elsewhere ? linked : hostCheckout);
  // Auto-deploy defers, then drains (docs/deploy-drain.md); a manual deploy still refuses in-flight turns.
  const auto = Boolean(flags["if-moved"]);
  const iso = (ms: number) => new Date(ms).toISOString();
  const wasDeferred = last?.status === "deferred" && typeof last.deferredSince === "string" && Number.isFinite(Date.parse(last.deferredSince));
  let deferred: DeployResult | null = null;
  // A drain the last tick left waiting still holds turns; a failure in this tick must lift it.
  if (auto && wasDeferred && last.drainingSince) drained.holding = true;
  const drainTurns = async (): Promise<string[]> => {
    const deadline = now() + DRAIN_WAIT_MS;
    for (;;) {
      if (await drain.hold(env, DRAIN_HOLD_MS)) drained.holding = true;
      const turns = await inflight(env);
      if (!turns.length || now() >= deadline) return turns;
      await wait(DRAIN_POLL_MS);
    }
  };
  // late: after the build, the last check before the restart. Before the build a due deferral lets the build run first,
  // so new turns are held only while the running ones finish, not through npm ci.
  const preflight = async (tree: string, late = false): Promise<string | null> => {
    if (flags.force) return null;
    const target = dbosVersion(tree);
    const dbos = runningDbos && target && runningDbos !== target ? `DBOS app version changes ${runningDbos} -> ${target}` : null;
    let turns = await inflight(env);
    if (auto && !dbos && turns.length) {
      const since = wasDeferred ? last.deferredSince as string : iso(now());
      const turnList = `${turns.length} turn(s) in flight (${turns.join(", ")})`;
      if (now() - Date.parse(since) < DEFER_MAX_MS) {
        deferred = { status: "deferred", deferredSince: since, line: `deferred: ${turnList} since ${since}` };
        return deferred.line as string;
      }
      const draining = wasDeferred && typeof last.drainingSince === "string" ? last.drainingSince as string : null;
      if (!late && !draining) return null;
      const drainFrom = draining ?? iso(now());
      turns = await drainTurns();
      if (turns.length) {
        deferred = { status: "deferred", deferredSince: since, drainingSince: drainFrom, line: `deferred: draining, ${turns.length} turn(s) in flight (${turns.join(", ")}) since ${since}` };
        return deferred.line as string;
      }
      deferred = null;
    }
    const reasons = [];
    if (turns.length) reasons.push(`${turns.length} runner turn(s) in flight (${turns.join(", ")})`);
    if (dbos) reasons.push(dbos);
    return reasons.length ? `${reasons.join("; ")}; --force restarts anyway` : null;
  };

  let built: DeployResult & { tree: string; ref: string; sha: string };
  if (flags.from === undefined) {
    const result: DeployResult = await deployHost(passJs({
      run, hostCheckout, env, ifMoved: Boolean(flags["if-moved"]), nodePath, npm, deployed: last?.deployed,
      build: ["run", "build"], returning: Boolean(flags.main) && elsewhere, failedSha: last?.failedSha, check: () => preflight(hostCheckout),
    }));
    if (result.status === "skipped" && deferred) return deferred;
    if (result.status !== "deployed") return result;
    built = { ...result, tree: hostCheckout, ref: "main", sha: result.to ?? "" };
  } else {
    const source = await resolveSource(flags.from, { run, hostCheckout, env, cwd });
    const { tree, ref } = source;
    let sha: string;
    if (source.kind === "branch") sha = await checkoutBranch({ run, hostCheckout, tree, branch: ref });
    else sha = (await run("git", ["rev-parse", "HEAD"], { cwd: tree, encoding: "utf8" })).stdout.trim();
    if (!flags["allow-dirty"] && await dirty(run, tree)) return skipped(`${tree} has local changes; --allow-dirty deploys them`);
    const before = await preflight(tree);
    if (before) return skipped(before);
    const [npmFile, ...npmArgs] = npm ?? npmCommand(mergeNode(nodePath, tree, env), env.PATH);
    const npmRun = (argv: string[]) => run(npmFile, [...npmArgs, ...argv], { cwd: tree, env, encoding: "utf8" });
    const ci = await npmRun(["ci", "--include=dev"]);
    if (ci.status !== 0) return failed(`npm ci --include=dev exited ${ci.status}`);
    const build = await npmRun(["run", "build"]);
    if (build.status !== 0) return failed(`UI build exited ${build.status}`);
    built = { status: "deployed", line: `deployed ${ref} ${sha.slice(0, SHORT)}`, tree, ref, sha };
  }
  // Turns may have started during the build.
  const late = await preflight(built.tree, true);
  if (late) return deferred ?? skipped(late);
  // The UI check failed: return to the last good tree, and report the failing sha and reason.
  const failBack = async (reason: string): Promise<DeployResult> => {
    const back = await rollBack({ env, run, hostCheckout, nodePath, npm, prior, failedTree: built.tree, failedSha: built.sha, reason });
    return { status: "failed", line: back.line, failedSha: built.sha, tree: back.tree ?? built.tree, ref: back.ref ?? built.ref, sha: back.sha ?? built.sha };
  };
  pointLink(env, built.tree);
  const restart = await run("systemctl", ["--user", "restart", `${installedServices(env, ["ui"])[0]}.service`], { encoding: "utf8" });
  if (restart.status !== 0) return failBack(`UI restart exited ${restart.status}`);
  const verify = await run(nodePath, [join(built.tree, "deploy", "verify-ui.mjs")], { cwd: built.tree, env, encoding: "utf8" });
  if (verify.status !== 0) return failBack(`UI verify exited ${verify.status}`);
  // Without this, installed plugin copies keep the code from the last temmo setup.
  if (!env.HOME) return built;
  try {
    const peers = refreshPluginCopies(built.tree, env.HOME);
    const failures = await updateInstalledPlugins(run, env, peers);
    if (refreshCursorPlugin(built.tree, env.HOME)) peers.push("cursor");
    const line = [built.line, ...(peers.length ? [`refreshed ${peers.join(", ")} plugin`] : []), ...failures].join("; ");
    return { ...built, line };
  } catch (error) {
    // The services already run the new tree; a stale plugin copy is reported, not a failed deploy.
    return { ...built, line: `${built.line}; plugin refresh failed: ${(error as Error).message}` };
  }
}

// A fresh copy alone leaves Claude and Codex on the version they installed; they load the update on restart.
async function updateInstalledPlugins(run: Run, env: NodeJS.ProcessEnv, peers: string[]): Promise<string[]> {
  const failures: string[] = [];
  for (const peer of peers) {
    for (const args of pluginUpdateCommands(peer)) {
      const cmd = `${peer} ${args.join(" ")}`;
      try {
        const r = await run(peer, args, { env, encoding: "utf8" });
        if (r.status === 0) continue;
        failures.push(`${cmd} failed: ${(r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n").pop()}`);
      } catch (error) {
        failures.push(`${cmd} failed: ${(error as Error).message}`);
      }
      break;
    }
  }
  return failures;
}
