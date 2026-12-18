// ADR 0007 (docs/adr/0007-dbos-default-workflow-engine.md, which keeps ADR 0006's rule): a feature exists on both workflow engines, or the ADR's
// single-engine list names it. The sqlite engine is checked at runtime; the DBOS engine is read from its source,
// so this test needs no Postgres and runs in every suite.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDurable } from "../lib/durable.ts";
import { openWorkflows } from "../lib/workflows.ts";

const ADR = new URL("../docs/adr/0007-dbos-default-workflow-engine.md", import.meta.url);
const WORKFLOWS = readFileSync(new URL("../lib/workflows.ts", import.meta.url), "utf8");
const DURABLE = readFileSync(new URL("../lib/durable.ts", import.meta.url), "utf8");

const sorted = (xs) => [...new Set(xs)].sort();

/** Member names of `interface <name> { ... }` in src. */
function interfaceMembers(src, name) {
  const body = src.match(new RegExp(`interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`))?.[1];
  assert.ok(body, `interface ${name} not found`);
  return sorted([...body.matchAll(/^\s+(?:readonly )?(\w+)\??[(:]/gm)].map((m) => m[1]));
}

/** Keys of the object literal that the `return {` line at index `at` opens (one key per line, or a run of shorthands). */
function literalKeys(src, at) {
  const lines = src.slice(at).split("\n");
  const indent = lines[0].match(/^\s*/)[0];
  const inner = indent + "  ";
  const keys = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith(indent + "}")) break;
    if (!line.startsWith(inner) || line[inner.length] === " " || line[inner.length] === "/") continue;
    const text = line.slice(inner.length);
    const shorthand = text.match(/^(\w+(?:, \w+)*),$/);
    if (shorthand) { keys.push(...shorthand[1].split(", ")); continue; }
    const key = text.match(/^(?:async |get )?(\w+)\s*[(:,]/)?.[1];
    if (key) keys.push(key);
  }
  return sorted(keys);
}

/** The single-engine names the ADR allows, from its `- **Single-engine features**:` bullet. */
function allowedSingleEngine() {
  const text = readFileSync(ADR, "utf8");
  const line = text.split("\n").find((l) => l.startsWith("- **Single-engine features**:"));
  assert.ok(line, "ADR 0007 has no '- **Single-engine features**:' bullet");
  return sorted([...line.matchAll(/`(\w+)` \((sqlite|dbos) only\)/g)].map((m) => m[1]));
}

/** Listed names on both engines or on neither: those entries are stale. */
function staleEntries(allowed, sqlite, dbos) {
  return allowed.filter((k) => sqlite.includes(k) === dbos.includes(k));
}

/** Keys the sqlite engine hands a workflow, read by running one. */
async function sqliteContextKeys() {
  const dir = mkdtempSync(join(tmpdir(), "engine-parity-"));
  const d = openDurable(join(dir, "wf.db"));
  let keys = [];
  d.register("parity.stale", async (ctx) => { keys = sorted(Object.keys(ctx)); return null; });
  try {
    await d.startWorkflow("parity.stale", "parity-stale-1", {});
    return keys;
  } finally {
    d.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Names on one side only must be in the ADR's list, and every listed name must still be on one side only. */
function assertParity(label, a, b) {
  const onlyOne = sorted([...a.filter((k) => !b.includes(k)), ...b.filter((k) => !a.includes(k))]);
  const allowed = allowedSingleEngine();
  for (const k of onlyOne) assert.ok(allowed.includes(k), `${label}: ${k} exists on one engine only; add it to both or name it in ADR 0007`);
  return onlyOne;
}

const dbosFnAt = WORKFLOWS.indexOf("async function openDbosEngine(");
const dbosEngineAt = WORKFLOWS.indexOf("\n  return {", dbosFnAt) + 1;
const dbosCtxAt = WORKFLOWS.lastIndexOf("    return {", WORKFLOWS.indexOf("get replaying()"));

test("the ADR keeps one Workflows interface and links this test", () => {
  const text = readFileSync(ADR, "utf8");
  assert.match(text, /- \*\*Status\*\*: (Proposed|Accepted)/);
  assert.match(text, /test\/workflow-engine-parity\.test\.mjs/);
  assert.match(text, /DBOS_APP_VERSION/);
});

test("both engines expose exactly the Workflows interface", async () => {
  const iface = interfaceMembers(WORKFLOWS, "Workflows");
  assert.ok(dbosFnAt > 0 && dbosEngineAt > dbosFnAt, "DBOS engine return not found in openDbosEngine (lib/workflows.ts)");
  const dbos = literalKeys(WORKFLOWS, dbosEngineAt);
  const dir = mkdtempSync(join(tmpdir(), "engine-parity-"));
  const wf = await openWorkflows({ file: join(dir, "wf.db") });
  try {
    const sqlite = sorted(Object.keys(wf));
    const oneSide = [...assertParity("engine", sqlite, dbos), ...assertParity("interface", iface, sqlite)];
    assert.deepEqual(oneSide.filter((k) => !allowedSingleEngine().includes(k)), []);
    for (const k of iface) assert.ok(sqlite.includes(k) || dbos.includes(k), `interface member ${k} is on neither engine`);
  } finally {
    await wf.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the raw sqlite log reaches callers only through the interface", () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-parity-"));
  const d = openDurable(join(dir, "wf.db"));
  try {
    const iface = interfaceMembers(WORKFLOWS, "Workflows").filter((k) => k !== "isAsync");
    assertParity("raw sqlite log", sorted(Object.keys(d)), iface);
  } finally {
    d.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("both engines hand a workflow the same context", async () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-parity-"));
  const d = openDurable(join(dir, "wf.db"));
  let sqlite = [];
  d.register("parity.ctx", async (ctx) => { sqlite = sorted(Object.keys(ctx)); return null; });
  try {
    await d.startWorkflow("parity.ctx", "parity-1", {});
    assert.ok(dbosCtxAt > 0, "DBOS workflow context not found in lib/workflows.ts");
    const dbos = literalKeys(WORKFLOWS, dbosCtxAt);
    assertParity("workflow context", sqlite, dbos);
    assertParity("context interface", interfaceMembers(DURABLE, "WorkflowContext"), sqlite);
  } finally {
    d.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stale check counts a context-only name as on one engine", () => {
  const engine = ["register", "startWorkflow"];
  assert.deepEqual(staleEntries(["pause"], [...engine, "pause"], engine), []);
  assert.deepEqual(staleEntries(["step"], [...engine, "step"], [...engine, "step"]), ["step"]);
  assert.deepEqual(staleEntries(["ghost"], engine, engine), ["ghost"]);
});

test("every name on the ADR's single-engine list is still on one engine only", async () => {
  const allowed = allowedSingleEngine();
  const dir = mkdtempSync(join(tmpdir(), "engine-parity-"));
  const wf = await openWorkflows({ file: join(dir, "wf.db") });
  try {
    const sqlite = [...sorted(Object.keys(wf)), ...(await sqliteContextKeys())];
    const dbos = [...literalKeys(WORKFLOWS, dbosEngineAt), ...literalKeys(WORKFLOWS, dbosCtxAt)];
    for (const k of staleEntries(allowed, sqlite, dbos)) assert.fail(`${k} is listed as single-engine but ${sqlite.includes(k) ? "both engines have it" : "neither engine has it"}; drop it from ADR 0007`);
  } finally {
    await wf.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
