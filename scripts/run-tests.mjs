#!/usr/bin/env node
// `npm test`: node --test once the host has free cores, with as many files at once as those cores allow, and the runner
// and bus timeouts scaled (lib/test-timeouts.ts). Up to 5 failed files rerun once, one at a time. Arguments pass to node
// --test. Importing this file runs nothing.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { busyCores, TEST_TIMEOUT_SCALE, testConcurrency, waitForCores, withoutConcurrency } from "../lib/test-timeouts.ts";

const START_WAIT_MS = 20 * 60_000;
export const TEST_FILES = "test/**/*.test.mjs";
const root = fileURLToPath(new URL("..", import.meta.url));
// node --test imports this into every test file's process, so the forced exit waits for the file's last result
// lines to reach the runner instead of dropping them (test/run-tests-results.test.mjs).
const FLUSH_BEFORE_EXIT = join(root, "test/helpers/flush-before-exit.mjs");

/**
 * The node --test argv for npm test. --test-force-exit ends a file once its tests finish even when a handle keeps its
 * event loop alive: --test-timeout cancels a stuck test, but without it that file's process, and the whole run, hang.
 * The forced exit can land before the file's last result lines are written, so --import lets every file flush stdout
 * before it exits (test/helpers/flush-before-exit.mjs).
 */
export function nodeTestArgs(concurrency, args) {
  const rest = withoutConcurrency(args);
  // Without file arguments node --test also runs test/helpers/*.mjs, and a helper's root after() hook hangs under --test-force-exit.
  const files = rest.some((arg) => /\.[cm]?js$/.test(arg) || arg.includes("*")) ? [] : [TEST_FILES];
  return ["--test", "--test-timeout=300000", "--test-force-exit", `--import=${FLUSH_BEFORE_EXIT}`, `--test-concurrency=${concurrency}`, "--test-global-setup=test/helpers/global-setup.mjs", ...rest, ...files];
}

/** The test files with a failing test in a node --test junit report, relative to root; a crashed file counts by its name. */
export function failedFiles(xml, base = root) {
  const files = new Set();
  for (const [tag] of String(xml).matchAll(/<testcase\b[^>]*>/g)) {
    if (!/\bfailure="/.test(tag)) continue;
    const file = tag.match(/\bfile="([^"]+)"/)?.[1] ?? tag.match(/\bname="([^"]+\.test\.mjs)"/)?.[1];
    if (file) files.add(relative(base, resolve(base, file)));
  }
  return [...files].sort();
}

/** Runs node --test with args; returns the exit code (1 when node was killed by a signal). */
export async function main(args, env = process.env, { sampleMs } = {}) {
  const cpus = availableParallelism();
  const sleep = async (ms) => { await wait(ms); };
  const waited = await waitForCores({ cpus, busy: () => busyCores({ sampleMs, sleep }), maxWaitMs: Number(env.TEMMO_TEST_START_WAIT_MS ?? START_WAIT_MS), sleep });
  if (waited >= 1000) console.error(`npm test: waited ${Math.round(waited / 1000)} s for free cores`);
  const concurrency = testConcurrency({ cpus, busy: await busyCores({ sampleMs, sleep }), env });
  const childEnv = { ...env, TEMMO_TEST_TIMEOUT_SCALE: env.TEMMO_TEST_TIMEOUT_SCALE || TEST_TIMEOUT_SCALE };
  // A caller's own reporter, or TEMMO_TEST_RERUN=0, gets the plain run with no rerun.
  if (env.TEMMO_TEST_RERUN === "0" || args.some((arg) => arg.startsWith("--test-reporter"))) return status(spawnSync(process.execPath, nodeTestArgs(concurrency, args), { cwd: root, stdio: "inherit", env: childEnv }));
  const dir = mkdtempSync(join(tmpdir(), "temmo-tests-"));
  try {
    const report = join(dir, "junit.xml");
    const reporters = ["--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=junit", `--test-reporter-destination=${report}`];
    const first = status(spawnSync(process.execPath, nodeTestArgs(concurrency, [...reporters, ...args]), { cwd: root, stdio: "inherit", env: childEnv }));
    if (first === 0) return 0;
    let failed = [];
    try { failed = failedFiles(readFileSync(report, "utf8")); } catch { return first; }
    // Timing tests fail under a loaded host; a test that fails again alone, one file at a time, is a real failure.
    if (!failed.length || failed.length > RERUN_MAX_FILES) return first;
    console.error(`npm test: rerunning ${failed.length} failed file(s) one at a time: ${failed.join(" ")}`);
    const again = status(spawnSync(process.execPath, nodeTestArgs(1, [...withoutFiles(args), ...failed]), { cwd: root, stdio: "inherit", env: childEnv }));
    if (again === 0) console.error(`npm test: passed on the serial rerun, so these failed only under load: ${failed.join(" ")}`);
    return again;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// More failed files than this is not load: the run is red, with no rerun.
const RERUN_MAX_FILES = 5;

function status(run) {
  if (run.error) throw run.error;
  return run.status ?? 1;
}

// The caller's flags without its file arguments or shard, so the rerun runs every failed file and no other.
export function withoutFiles(args) {
  return args.filter((arg) => !(/\.[cm]?js$/.test(arg) || arg.includes("*") || arg.startsWith("--test-shard=")));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
