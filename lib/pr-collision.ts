// Open PR collision matrix: git merge conflicts and shared files, plus a merge order when one exists.
import { execRun, HOST_CHECKOUT, type LandRun } from "./land.ts";

type Scope = { run?: LandRun; cwd?: string; now?: () => number };

export type PrCollisionInput = { number: number; headSha: string };
export type PairCell = {
  a: number;
  b: number;
  /** Paths both PRs touch; empty when either file list could not be read. */
  sameFiles: string[] | null;
  /** True when merge-tree reports a conflict; false when clean; omitted when the check did not run. */
  gitConflict?: boolean;
};
export type CollisionMatrix = {
  pairs: PairCell[];
  /** Numbers in a safe first-to-last merge order, or null when no sequence lands every conflicting PR. */
  mergeOrder: number[] | null;
  stale?: boolean;
  /** Set while git still works this matrix out; the pairs are not known yet. */
  checking?: boolean;
  /** Set when git could not compare these PRs; it is tried again after RETRY_MS. */
  failed?: boolean;
};

const CACHE_MS = 5 * 60_000;
// The page asks every few seconds while it is open, so a comparison nobody asked about for this long has no reader left.
const UNREAD_MS = 60_000;
const RETRY_MS = 60_000;
const MAX_PERMUTE = 8;
const PAIRS_KEPT = 5_000;
const SHA = /^[0-9a-f]{40}$/;

// Whether two commits conflict never changes, so a new head only checks its own pairs.
const knownPairs = new Map<string, boolean>();
type Held = { key: string; at: number; wanted: string; askedAt: number; failed?: { key: string; at: number }; value?: CollisionMatrix; running?: Promise<void> };
const heldMatrices = new Map<string, Held>();
// Every comparison of this process takes its turn here, so git runs one merge at a time however many projects are listed.
let turns: Promise<void> = Promise.resolve();

let cache: { key: string; at: number; value: CollisionMatrix } | undefined;

async function git(run: LandRun, cwd: string, argv: string[]) {
  const result = await run("git", ["-C", cwd, ...argv]);
  if (result.status !== 0) {
    const line = String(result.stderr ?? "").trim().split("\n").pop() ?? "";
    throw new Error(line || `git ${argv[0]} exit ${result.status}`);
  }
  return String(result.stdout ?? "").trim();
}

function orderedPair(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

/** Paths changed on this PR relative to origin/main. */
export async function prChangedFiles(scope: Scope, headSha: string): Promise<string[] | null> {
  if (!SHA.test(headSha)) return null;
  const run = scope.run ?? execRun;
  const cwd = scope.cwd ?? HOST_CHECKOUT;
  try {
    const text = await git(run, cwd, ["diff", "--name-only", `origin/main...${headSha}`]);
    return text ? text.split("\n").filter(Boolean).sort() : [];
  } catch {
    return null;
  }
}

function intersect(a: string[] | null, b: string[] | null): string[] | null {
  if (!a || !b) return null;
  const right = new Set(b);
  return a.filter(path => right.has(path));
}

function mergeTreeText(result: { stdout?: unknown; stderr?: unknown }) {
  return `${String(result.stdout ?? "")}\n${String(result.stderr ?? "")}`;
}

function mergeTreeConflicts(text: string) {
  return /\bCONFLICT\b/m.test(text) || /changed in both/i.test(text) || /^\+<<<<<<</m.test(text);
}

/** merge-tree of two heads; false when clean, true on conflict, null when the check did not run. */
export async function pairGitConflict(scope: Scope, _base: string, one: string, two: string): Promise<boolean | null> {
  if (!SHA.test(one) || !SHA.test(two)) return null;
  const run = scope.run ?? execRun;
  const cwd = scope.cwd ?? HOST_CHECKOUT;
  const key = `${cwd}|${one}|${two}`;
  const known = knownPairs.get(key);
  if (known !== undefined) return known;
  const result = await run("git", ["-C", cwd, "merge-tree", one, two]);
  const conflict = mergeTreeConflicts(mergeTreeText(result));
  if (!conflict && result.status !== 0) return null;
  if (knownPairs.size >= PAIRS_KEPT) knownPairs.clear();
  knownPairs.set(key, conflict);
  return conflict;
}

async function mergeOnto(scope: Scope, base: string, head: string): Promise<{ ok: boolean; tip: string }> {
  const run = scope.run ?? execRun;
  const cwd = scope.cwd ?? HOST_CHECKOUT;
  const result = await run("git", ["-C", cwd, "merge-tree", base, head]);
  const text = mergeTreeText(result);
  if (mergeTreeConflicts(text) || result.status !== 0) return { ok: false, tip: base };
  const tree = text.split("\n").find(line => SHA.test(line.trim()))?.trim();
  if (!tree) return { ok: false, tip: base };
  try {
    // commit-tree exits 128 when the checkout has no user.name/email; the sim commit is never pushed.
    const tip = await git(run, cwd, [
      "-c", "user.name=temmo-collision",
      "-c", "user.email=temmo-collision@localhost",
      "commit-tree", tree, "-p", base, "-p", head, "-m", "collision-sim",
    ]);
    return { ok: true, tip };
  } catch {
    return { ok: false, tip: base };
  }
}

/** Whether this order merges every head onto main without conflict. */
export async function mergeSequenceOk(scope: Scope, main: string, order: number[], heads: Map<number, string>) {
  let tip = main;
  for (const number of order) {
    const head = heads.get(number);
    if (!head) return false;
    const step = await mergeOnto(scope, tip, head);
    if (!step.ok) return false;
    tip = step.tip;
  }
  return true;
}

function everyPairGitChecked(pairs: PairCell[]) {
  return pairs.every(pair => pair.gitConflict !== undefined);
}

/** Picks a merge order when every pair was git-checked and none conflict; null otherwise. */
export function pickMergeOrder(numbers: number[], conflicts: PairCell[]) {
  if (!numbers.length) return [];
  if (numbers.length === 1) return numbers;
  if (!everyPairGitChecked(conflicts)) return null;
  const gitPairs = conflicts.filter(pair => pair.gitConflict);
  if (!gitPairs.length) return [...numbers].sort((a, b) => a - b);
  return null;
}

/** Runs pickMergeOrder, then searches the orders when git conflicts exist (small N), lowest number first. */
export async function resolveMergeOrder(scope: Scope, main: string, prs: PrCollisionInput[], conflicts: PairCell[]) {
  const numbers = prs.map(pr => pr.number);
  if (!everyPairGitChecked(conflicts)) return null;
  const quick = pickMergeOrder(numbers, conflicts);
  if (quick) return quick;
  if (numbers.length > MAX_PERMUTE) return null;
  const heads = new Map(prs.map(pr => [pr.number, pr.headSha]));
  // The PRs already merged decide what can follow, whatever their order, so a set that led nowhere is tried once.
  const dead = new Set<string>();
  const search = async (tip: string, merged: number[]): Promise<number[] | null> => {
    if (merged.length === numbers.length) return merged;
    for (const number of numbers) {
      if (merged.includes(number)) continue;
      const next = [...merged, number], set = next.toSorted((a, b) => a - b).join();
      if (dead.has(set)) continue;
      const step = await mergeOnto(scope, tip, heads.get(number) as string);
      const order = step.ok ? await search(step.tip, next) : null;
      if (order) return order;
      if (step.ok) dead.add(set);
    }
    return null;
  };
  return search(main, []);
}

async function prepareRepo(scope: Scope, prs: PrCollisionInput[]) {
  const run = scope.run ?? execRun;
  const cwd = scope.cwd ?? HOST_CHECKOUT;
  const mainFetch = await run("git", ["-C", cwd, "fetch", "--quiet", "--no-write-fetch-head", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  if (mainFetch.status !== 0) return null;
  const pulls = prs.map(pr => `+refs/pull/${pr.number}/head:refs/remotes/pr/${pr.number}`);
  const all = await run("git", ["-C", cwd, "fetch", "--quiet", "--no-write-fetch-head", "origin", ...pulls]);
  // One missing ref fails the whole fetch, so each PR is then asked for alone.
  if (all.status !== 0) for (const pr of prs) {
    const pull = await run("git", ["-C", cwd, "fetch", "--quiet", "--no-write-fetch-head", "origin", `+refs/pull/${pr.number}/head:refs/remotes/pr/${pr.number}`]);
    if (pull.status !== 0 && SHA.test(pr.headSha)) {
      await run("git", ["-C", cwd, "fetch", "--quiet", "origin", pr.headSha]);
    }
  }
  try {
    return (await git(run, cwd, ["rev-parse", "origin/main"])).trim();
  } catch {
    return null;
  }
}

function cacheKey(main: string, prs: PrCollisionInput[]) {
  const rows = [...prs].sort((a, b) => a.number - b.number).map(pr => `${pr.number}:${pr.headSha}`).join("|");
  return `${main}|${rows}`;
}

/** Pairwise matrix for open PR heads against origin/main; gitConflict omitted when merge-tree did not run. */
export async function computeCollisionMatrix(scope: Scope, prs: PrCollisionInput[]): Promise<CollisionMatrix> {
  if (prs.length < 2) return { pairs: [], mergeOrder: prs.length ? [prs[0].number] : [] };
  const main = await prepareRepo(scope, prs);
  if (!main) return { pairs: [], mergeOrder: null };
  const files = new Map<number, string[] | null>();
  for (const pr of prs) files.set(pr.number, await prChangedFiles(scope, pr.headSha));
  const pairs: PairCell[] = [];
  for (let i = 0; i < prs.length; i += 1) {
    for (let j = i + 1; j < prs.length; j += 1) {
      const [a, b] = orderedPair(prs[i].number, prs[j].number);
      const one = prs[i].number === a ? prs[i] : prs[j];
      const two = prs[i].number === a ? prs[j] : prs[i];
      const sameFiles = intersect(files.get(one.number) ?? null, files.get(two.number) ?? null);
      const gitConflict = await pairGitConflict(scope, main, one.headSha, two.headSha);
      const cell: PairCell = { a, b, sameFiles };
      if (gitConflict !== null) cell.gitConflict = gitConflict;
      pairs.push(cell);
    }
  }
  const mergeOrder = await resolveMergeOrder(scope, main, prs, pairs);
  return { pairs, mergeOrder };
}

/** Cached collision matrix; refetches git only when main or a PR head changes. */
export async function collisionMatrixCached(scope: Scope, prs: PrCollisionInput[]): Promise<CollisionMatrix> {
  const now = scope.now?.() ?? Date.now();
  const run = scope.run ?? execRun;
  const cwd = scope.cwd ?? HOST_CHECKOUT;
  let main = "";
  try {
    main = await git(run, cwd, ["rev-parse", "origin/main"]);
  } catch {
    return computeCollisionMatrix(scope, prs);
  }
  const key = cacheKey(main, prs);
  if (cache && cache.key === key && now - cache.at < CACHE_MS) return { ...cache.value, stale: false };
  const value = await computeCollisionMatrix(scope, prs);
  cache = { key, at: now, value };
  return value;
}

/**
 * The matrix git last worked out for these heads, without waiting: a missing or old one is worked out behind the answer.
 * That work is shared by everyone who asks, and stops when the heads moved on or nobody asks any more.
 */
export async function collisionMatrixNow(scope: Scope, prs: PrCollisionInput[]): Promise<CollisionMatrix> {
  const cwd = scope.cwd ?? HOST_CHECKOUT, run = scope.run ?? execRun, clock = scope.now ?? Date.now;
  const mainNow = () => git(run, cwd, ["rev-parse", "origin/main"]).catch(() => "");
  const key = cacheKey(await mainNow(), prs);
  const held: Held = heldMatrices.get(cwd) ?? { key: "", at: 0, wanted: "", askedAt: 0 };
  heldMatrices.set(cwd, held);
  Object.assign(held, { wanted: key, askedAt: clock() });
  const same = held.key === key && held.value;
  if (same && clock() - held.at < CACHE_MS) return same;
  if (held.failed?.key === key && clock() - held.failed.at < RETRY_MS) return { ...(same ? { ...same, stale: true } : { pairs: [], mergeOrder: null }), failed: true };
  let stopped = false;
  const read = { cwd, run: ((...args) => {
    stopped ||= held.wanted !== key || clock() - held.askedAt > UNREAD_MS;
    if (stopped) throw new Error("nobody waits for this comparison");
    return run(...args);
  }) as LandRun };
  const compare = async () => {
    // The same main and heads merge the same way, so an old matrix needs only the fetch that shows neither moved.
    const value = same && cacheKey(await prepareRepo(read, prs) ?? "", prs) === key ? same : await computeCollisionMatrix(read, prs);
    if (!stopped && !value.pairs.length) throw new Error("git could not read origin/main");
    // The work fetched main, so the matrix belongs to the main it found.
    if (!stopped) Object.assign(held, { key: cacheKey(await mainNow(), prs), at: clock(), value, failed: undefined });
  };
  held.running ??= turns = turns.then(compare).catch(() => { if (!stopped) held.failed = { key, at: clock() }; }).finally(() => { held.running = undefined; });
  return same ? { ...same, stale: true } : { pairs: [], mergeOrder: null, checking: true };
}

/** Resets the in-memory caches (tests). */
export function resetCollisionCache() {
  cache = undefined;
  knownPairs.clear();
  heldMatrices.clear();
}
