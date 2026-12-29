/**
 * Harness² v2 risk floor and gating review (docs/harness2-v2.md step 4, R2.1-R2.3, R3.2).
 * Portable core: plain node ESM, no dependencies, needs only git and gh (and reads recorded verify from verify.mjs).
 * floor() sets the minimum risk level from facts a script can read; checkVerdict() lets a reviewer on
 * another model raise that floor, never lower it; decide() says whether the level merges on its own
 * or waits for the operator.
 */
import { spawnSync } from "node:child_process";
import { checkRecord } from "./verify.mjs";

export const LEVELS = ["low", "medium", "high"];
const RANK = Object.fromEntries(LEVELS.map((l, i) => [l, i]));
export const RISK_FILE = ".harness/risk.yaml";

function assertLevel(level, where) {
  if (!LEVELS.includes(level)) throw new Error(`risk.yaml: ${where} names an unknown level ${JSON.stringify(level)} (use low, medium or high)`);
  return level;
}

function scalar(text) {
  const v = text.trim().replace(/^(["'])(.*)\1$/, "$2");
  return /^\d+$/.test(v) ? Number(v) : v;
}

/**
 * parseRiskFile(text) -> nested objects and lists. A small YAML subset, so the core needs no dependency:
 * "key: value" lines, "key:" opening an indented block, and "- item" lists indented under their key.
 * Comments start with "#" at the line start or after a space.
 */
export function parseRiskFile(text) {
  const root = {};
  const claim = (node, key) => {
    if (Object.hasOwn(node, key)) throw new Error(`risk.yaml: ${key} appears twice`);
  };
  const stack = [{ indent: -1, node: root }];
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/(^|\s)#.*$/, "").replace(/\s+$/, "");
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    while (stack.length > 1 && stack.at(-1).indent >= indent) stack.pop();
    const top = stack.at(-1);
    if (body.startsWith("- ")) {
      if (top.placeholder) {
        top.node = [];
        top.parent[top.key] = top.node;
        top.placeholder = false;
      }
      if (!Array.isArray(top.node)) throw new Error(`risk.yaml: list item without a key: ${body}`);
      top.node.push(scalar(body.slice(2)));
      continue;
    }
    const m = body.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m || Array.isArray(top.node)) throw new Error(`risk.yaml: cannot read line: ${body}`);
    claim(top.node, m[1]);
    top.placeholder = false;
    if (m[2] === "") {
      const child = {};
      top.node[m[1]] = child;
      stack.push({ indent, node: child, parent: top.node, key: m[1], placeholder: true });
    } else {
      top.node[m[1]] = scalar(m[2]);
    }
  }
  return root;
}

const SECTIONS = ["paths", "areas", "uncounted", "diff", "tests", "checks"];

function globList(value, where) {
  const list = Array.isArray(value) ? value.map(String) : typeof value === "object" ? [] : [String(value)];
  if (!list.length) throw new Error(`risk.yaml: ${where} is empty`);
  return list;
}

/**
 * loadRules(text) -> {paths, areas, uncounted, diff, tests, checks}; docs/harness2-v2.md "Risk rules" gives the format.
 * Missing sections are empty. A misspelled section, an area without its reason or an empty list throws, so a typo cannot drop a rule.
 */
export function loadRules(text) {
  const raw = parseRiskFile(text);
  for (const key of Object.keys(raw)) if (!SECTIONS.includes(key)) throw new Error(`risk.yaml: unknown section ${key}`);
  const paths = {};
  for (const [level, globs] of Object.entries(raw.paths ?? {})) {
    assertLevel(level, "paths");
    paths[level] = Array.isArray(globs) ? globs.map(String) : [String(globs)];
  }
  const areas = Object.entries(raw.areas ?? {}).map(([name, area]) => {
    assertLevel(area.level, `areas.${name}`);
    if (typeof area.why !== "string" || !area.why) throw new Error(`risk.yaml: areas.${name} needs a why`);
    for (const key of Object.keys(area)) if (!["level", "why", "paths", "lines", "removes"].includes(key)) throw new Error(`risk.yaml: areas.${name} has an unknown key ${key}`);
    return {
      name,
      level: area.level,
      why: area.why,
      paths: globList(area.paths ?? {}, `areas.${name}.paths`),
      ...(area.lines === undefined ? {} : { lines: globList(area.lines, `areas.${name}.lines`) }),
      ...(area.removes === undefined ? {} : { removes: globList(area.removes, `areas.${name}.removes`) }),
    };
  });
  const uncounted = Object.entries(raw.uncounted ?? {}).map(([kind, globs]) => ({ kind, globs: globList(globs, `uncounted.${kind}`) }));
  const diff = {};
  for (const [level, n] of Object.entries(raw.diff ?? {})) {
    assertLevel(level, "diff");
    if (typeof n !== "number") throw new Error(`risk.yaml: diff.${level} must be a number of changed lines`);
    diff[level] = n;
  }
  const tests = {};
  for (const [key, level] of Object.entries(raw.tests ?? {})) {
    if (key === "files") {
      tests.files = globList(level, "tests.files");
      continue;
    }
    if (!["removed", "skipped"].includes(key)) throw new Error(`risk.yaml: unknown key tests.${key}`);
    tests[key] = assertLevel(level, `tests.${key}`);
  }
  const checks = { failed: "high", unverified: "medium", ...(raw.checks ?? {}) };
  assertLevel(checks.failed, "checks.failed");
  assertLevel(checks.unverified, "checks.unverified");
  return { paths, areas, uncounted, diff, tests, checks };
}

/** globToRegExp(glob): "*" stays in one path segment, "**" crosses directories. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") {
      re += "[^/]*";
    } else {
      re += c.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

const matches = (globs, path) => globs.some((g) => globToRegExp(g).test(path));
/** Both names of a change: a rename or a move counts where the file was too. */
const namesOf = (change) => [change.path, change.oldPath].filter(Boolean);

/**
 * changedLines(change) -> {added, removed}, or null when the patch is missing or shorter than GitHub's own counts.
 * GitHub leaves out a large or binary patch, so null means "cannot tell" and every reader of it assumes the worst.
 */
export function changedLines({ status, additions, deletions, patch }) {
  if (status === "renamed" && additions + deletions === 0) return { added: [], removed: [] };
  if (typeof patch !== "string") return null;
  const lines = patch.split("\n");
  const added = lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
  const removed = lines.filter((l) => l.startsWith("-")).map((l) => l.slice(1));
  return added.length === additions && removed.length === deletions ? { added, removed } : null;
}

const some = (names, max = 3) => `${names.slice(0, max).join(", ")}${names.length > max ? ` and ${names.length - max} more` : ""}`;

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TEST_CASE = /^\s*(?:test|it)(?:\.\w+)*\s*\(/;
// A condition such as { skip: !chrome && "no Chrome" } stays legal; these forms switch a case off on every machine.
const TEST_OFF = /\b(?:test|it|describe|suite|t)\.(?:skip|todo|only)\s*\(|\b(?:skip|todo|only):\s*(?:true|["'`])/;

/** The test rules, per file: a gain in one file does not hide a loss in another. An unreadable patch of an existing test counts as a loss. */
function testRules(changes, levels) {
  const lost = [];
  const off = [];
  const runs = (name) => (levels.files ? matches(levels.files, name) : TEST_FILE.test(name));
  for (const change of changes) {
    const was = change.oldPath ?? change.path;
    if (![was, change.path].some((n) => TEST_FILE.test(n) || runs(n))) continue;
    const lines = changedLines(change);
    const count = (list, re) => list.filter((l) => re.test(l)).length;
    const moved = runs(was) && !runs(change.path);
    if (moved || change.status === "removed" || (!lines && change.status !== "added") || (lines && count(lines.removed, TEST_CASE) > count(lines.added, TEST_CASE))) lost.push(was);
    if (lines && count(lines.added, TEST_OFF) > count(lines.removed, TEST_OFF)) off.push(change.path);
  }
  const fired = [];
  if (levels.removed && lost.length) fired.push({ rule: "tests:removed", level: levels.removed, detail: `removes test cases (${some(lost)})` });
  if (levels.skipped && off.length) fired.push({ rule: "tests:skipped", level: levels.skipped, detail: `switches off test cases (${some(off)})` });
  return fired;
}

/**
 * floor({files, changes, diffLines, checksFailed, verifyOk, truncated, rulesProblem}, rules) -> {level, why, rules: [{rule, level, detail}]}
 * The level is the highest one any fired rule sets; no rule fired is low. Each fired rule says why in words, and why joins
 * the ones that set the level. changes carries GitHub's per-file facts; without it, files are names whose lines nobody read.
 */
export function floor({ files = [], changes, diffLines = 0, checksFailed = false, verifyOk = true, truncated = false, rulesProblem = "" }, rules) {
  const fired = [];
  const { paths = {}, areas = [], uncounted = [], diff = {}, tests = {}, checks = { failed: "high", unverified: "medium" } } = rules;
  const list = changes ?? files.map((path) => ({ path }));
  // A listing that is not the whole PR can hide a high path, so it fails closed.
  if (truncated) fired.push({ rule: "files:truncated", level: "high", detail: "the PR's file list is incomplete or its head moved, so a dangerous file could be hidden" });
  if (rulesProblem) fired.push({ rule: "rules:unreadable", level: "high", detail: `the risk rules on the base branch could not be read: ${rulesProblem}` });
  for (const area of areas) {
    const hit = list.filter((c) => namesOf(c).some((n) => matches(area.paths, n)) && touches(c, area)).map((c) => c.path);
    if (hit.length) fired.push({ rule: `paths:${area.level}`, area: area.name, level: area.level, detail: `${area.why} (${some(hit)})` });
  }
  for (const [level, globs] of Object.entries(paths)) {
    for (const change of list) {
      const glob = globs.find((g) => namesOf(change).some((n) => globToRegExp(g).test(n)));
      if (glob) fired.push({ rule: `paths:${level}`, level, detail: `${change.path} matches ${glob}` });
    }
  }
  fired.push(...testRules(list, tests));
  const size = sizeOf(changes, uncounted, diffLines);
  for (const level of ["medium", "high"]) {
    const limit = diff[level];
    if (limit !== undefined && size.code >= limit) fired.push({ rule: `diff:${level}`, level, detail: `large: ${size.code} changed lines of code, at or over ${limit}${size.rest}` });
  }
  if (checksFailed) fired.push({ rule: "checks:failed", level: checks.failed, detail: "a check failed" });
  if (!verifyOk) fired.push({ rule: "checks:unverified", level: checks.unverified, detail: "no passing recorded verify at the head" });
  const level = fired.reduce((max, r) => (RANK[r.level] > RANK[max] ? r.level : max), "low");
  return { level, why: fired.filter((r) => r.level === level).map((r) => r.detail).join("; "), rules: fired };
}

/** Whether a change holds a text the area names: lines on either side, removes on removed lines. Neither named means any change does; an unreadable patch counts as yes. */
function touches(change, { lines: words = [], removes = [] }) {
  if (!words.length && !removes.length) return true;
  const lines = changedLines(change);
  if (!lines) return true;
  const holds = (list, texts) => list.some((l) => texts.some((t) => l.includes(t)));
  return holds(lines.added, words) || holds(lines.removed, [...words, ...removes]);
}

/** Changed lines of code, and in words the lines of each uncounted kind. A file counts as a kind only when both its names do. */
function sizeOf(changes, uncounted, diffLines) {
  if (!changes) return { code: diffLines, rest: "" };
  let code = 0;
  const kinds = {};
  for (const change of changes) {
    const n = change.additions + change.deletions;
    const kind = uncounted.find((k) => namesOf(change).every((name) => matches(k.globs, name)))?.kind;
    if (kind) kinds[kind] = (kinds[kind] ?? 0) + n;
    else code += n;
  }
  const rest = Object.entries(kinds).filter(([, n]) => n).map(([kind, n]) => `${n} ${kind}`).join(", ");
  return { code, rest: rest && ` (not counted: ${rest})` };
}

/**
 * checkVerdict({floor, verdict, reason}) -> {ok, level, reason}
 * A reviewer may set the level at or above the floor. A raise must cite why; a lower verdict is refused.
 */
export function checkVerdict({ floor: base, verdict, reason }) {
  if (!LEVELS.includes(verdict)) return { ok: false, reason: `unknown level ${JSON.stringify(verdict)}` };
  if (RANK[verdict] < RANK[base]) return { ok: false, reason: `refused: the floor is ${base}; a reviewer may raise the risk, never lower it` };
  if (RANK[verdict] > RANK[base] && !String(reason ?? "").trim()) return { ok: false, reason: "a raise above the floor must cite why" };
  return { ok: true, level: verdict, reason: String(reason ?? "") };
}

/** checkReviewer({author, reviewer}) -> {ok, reason}: the reviewer runs on a model other than the author's. */
export function checkReviewer({ author, reviewer }) {
  const a = String(author ?? "").trim().toLowerCase();
  const r = String(reviewer ?? "").trim().toLowerCase();
  if (!a) return { ok: false, reason: "name the author's model so the reviewer can differ from it" };
  if (!r) return { ok: false, reason: "name the reviewer's model" };
  if (a === r) return { ok: false, reason: `the reviewer must run on a model other than the author's (${r})` };
  return { ok: true, reason: `reviewer ${r} differs from author ${a}` };
}

/** ciStateOf(checks) -> "waiting" while a check is pending or none reported, "failed" on a fail or cancel, else "passed". */
export function ciStateOf(checks) {
  if (!checks.length || checks.some((c) => c.bucket === "pending")) return "waiting";
  if (checks.some((c) => c.bucket === "fail" || c.bucket === "cancel")) return "failed";
  return "passed";
}

/**
 * decide({level, ciState, verifyOk, why}) -> {action, reason}
 * action: "merge" (low or medium, CI green, verify matches), "operator" (high waits for the operator), "wait".
 */
export function decide({ level, ciState, verifyOk, why = "" }) {
  if (ciState !== "passed") return { action: "wait", reason: `CI is ${ciState}` };
  if (!verifyOk) return { action: "wait", reason: "the recorded verify does not match the head" };
  if (level === "high") return { action: "operator", reason: `high risk waits for the operator${why && `: ${why}`}` };
  return { action: "merge", reason: `${level} risk: CI green and verify matches` };
}

/** reviewStatus(level) -> the harness/review commit status: pending for high (the operator decides), else success. */
export function reviewStatus(level) {
  if (level === "high") return { state: "pending", description: "risk high: waits for the operator" };
  return { state: "success", description: `risk ${level}: reviewed` };
}

function defaultGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 127, stdout: r.stdout || "", stderr: r.stderr || r.error?.message || "" };
}

const FILE_FIELDS = ".[] | {path: .filename, oldPath: .previous_filename, status, additions, deletions, patch}";

/**
 * gatherFacts({pr, gh}) -> {sha, base, files, changes, truncated, diffLines, checks, ciState, checksFailed, verifyOk, verifyReason}
 * Reads the PR's files with their old names and patches, its checks and its recorded verify through gh.
 */
export function gatherFacts({ pr, gh = defaultGh }) {
  const view = gh(["pr", "view", String(pr), "--json", "body,headRefOid,baseRefName,additions,deletions,changedFiles"]);
  if (view.status !== 0) throw new Error(`gh pr view ${pr} failed: ${(view.stderr || view.stdout).trim()}`);
  const v = JSON.parse(view.stdout);
  // gh pr checks exits 1 on a failed check and 8 on a pending one; the JSON is still on stdout.
  const ch = gh(["pr", "checks", String(pr), "--json", "name,bucket"]);
  let checks = [];
  try {
    // The gate's own harness/review status is the review, not CI: a high review's pending status would wait forever.
    checks = JSON.parse(ch.stdout).filter((c) => c.name !== "harness/review");
  } catch {
    if (!/no checks reported/i.test(`${ch.stderr}${ch.stdout}`)) throw new Error(`gh pr checks ${pr} failed: ${(ch.stderr || ch.stdout).trim()}`);
  }
  const verify = checkRecord(v.body || "", v.headRefOid || "");
  const { changes, truncated } = readChanges({ pr, gh, total: v.changedFiles });
  // A push between the two reads would rate one head's files as another's, so a moved head counts as an incomplete list.
  const again = gh(["pr", "view", String(pr), "--json", "headRefOid,baseRefName"]);
  const now = again.status === 0 ? JSON.parse(again.stdout) : {};
  const moved = now.headRefOid !== v.headRefOid || now.baseRefName !== v.baseRefName;
  return {
    sha: v.headRefOid || "",
    base: v.baseRefName || "",
    files: changes.map((c) => c.path),
    changes,
    truncated: truncated || moved,
    diffLines: (v.additions || 0) + (v.deletions || 0),
    checks,
    ciState: ciStateOf(checks),
    checksFailed: checks.some((c) => c.bucket === "fail" || c.bucket === "cancel"),
    verifyOk: verify.ok,
    verifyReason: verify.reason,
  };
}

/** The PR's files from the paginated endpoint (gh pr view stops at 100 and names no old path); truncated unless every one arrived. */
function readChanges({ pr, gh, total }) {
  const api = gh(["api", "--paginate", `repos/{owner}/{repo}/pulls/${pr}/files?per_page=100`, "--jq", FILE_FIELDS]);
  let changes = [];
  try {
    changes = api.stdout.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  } catch {
    return { changes: [], truncated: true };
  }
  const whole = changes.every((c) => typeof c?.path === "string" && Number.isInteger(c.additions) && Number.isInteger(c.deletions));
  return whole ? { changes, truncated: api.status !== 0 || changes.length !== total } : { changes: [], truncated: true };
}

/**
 * baseRules({base, gh, fallback}) -> {rules, problem}: risk.yaml as committed on the PR's base branch, so a PR cannot
 * lower its own risk. A base without the file gets fallback; every other failure names a problem, which floor() rates high.
 */
export function baseRules({ base, gh = defaultGh, fallback }) {
  const none = (problem) => ({ rules: loadRules(fallback), problem });
  if (!base) return none("the PR names no base branch");
  const ref = gh(["api", `repos/{owner}/{repo}/git/ref/heads/${base.split("/").map(encodeURIComponent).join("/")}`, "--jq", ".object.sha"]);
  const sha = ref.stdout.trim();
  if (ref.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return none(`no commit for base branch ${base}`);
  const file = gh(["api", "-H", "Accept: application/vnd.github.raw+json", `repos/{owner}/{repo}/contents/${RISK_FILE}?ref=${sha}`]);
  if (file.status !== 0) return /HTTP 404/.test(file.stderr) ? { rules: loadRules(fallback), problem: "" } : none(`gh could not fetch ${RISK_FILE}`);
  try {
    const rules = loadRules(file.stdout);
    if (!rules.paths.high?.length && !rules.areas.some((a) => a.level === "high")) return none(`${RISK_FILE} rates nothing high`);
    return { rules, problem: "" };
  } catch (e) {
    return none(e.message);
  }
}
