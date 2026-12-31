// A browser on a UI whose runner starts comparison attempts by writing the session records a real one would; `finish` ends their turns.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { writeOwned } from "../../lib/sessions/registry.ts";
import { phoneFixture } from "../../tools/smoke-ui.mjs";
import { readComparison } from "../../lib/comparison.ts";
import { gatewayCli } from "./gateway-cli.mjs";
import { until } from "./runner-ctx.mjs";
import { tempDir } from "./tmp.mjs";

const PHONE = { isMobile: true, hasTouch: true };
const FAKE_OPENSHELL = fileURLToPath(new URL("./fake-openshell.mjs", import.meta.url));
const SHOTS = process.env.TEMMO_SHOTS_DIR;

export const SIZES = [
  ["360-dark", { viewport: { width: 360, height: 780 }, colorScheme: "dark", ...PHONE }],
  ["390-light", { viewport: { width: 390, height: 844 }, colorScheme: "light", ...PHONE }],
  ["1280-dark", { viewport: { width: 1280, height: 860 }, colorScheme: "dark" }],
  ["1280-light", { viewport: { width: 1280, height: 860 }, colorScheme: "light" }],
];
export const DARK_PHONE = { viewport: { width: 390, height: 844 }, colorScheme: "dark", ...PHONE };

/** `answer(input)` may refuse a start with `{status, body}`; `sandbox: false` leaves OpenShell off the machine, `boxes: true` puts a fake one there that runs commands. */
export async function compareWorld(t, context, { answer = () => null, sandbox = true, boxes = false, onStart = () => ({}), onClose = () => null, extra = {} } = {}) {
  const bin = tempDir(t, "temmo-compare-bin-");
  for (const name of ["claude", "codex"]) { writeFileSync(join(bin, name), "#!/bin/sh\necho '{\"loggedIn\":true}'\n"); chmodSync(join(bin, name), 0o755); }
  if (boxes) {
    writeFileSync(join(bin, "openshell"), `#!/bin/sh\ncase "$1" in status) exit 0;; esac\nFAKE_OPENSHELL_STATE='${join(bin, "boxes.json")}' exec '${process.execPath}' '${FAKE_OPENSHELL}' "$@"\n`);
    chmodSync(join(bin, "openshell"), 0o755);
  } else if (sandbox) gatewayCli(bin);
  const starts = [];
  const closed = [];
  let fixture;
  const cfg = () => ({ stateDir: fixture.stateDir, project: fixture.project });
  const records = new Map();
  const own = (n, fields) => { records.set(n, { ...records.get(n), ...fields, updatedAt: Date.now() }); writeOwned(cfg(), records.get(n)); };
  const real = {
    health: async () => ({ status: 200, body: {} }),
    close: async address => {
      closed.push(address);
      const refused = onClose(address);
      if (refused) return refused;
      for (const [n, record] of records) if (record.address === address) own(n, { status: "ended" });
      return { status: 200, body: { status: "ended" } };
    },
    queuedStarts: async () => ({ status: 200, body: { starts: [] } }),
    start: async input => {
      starts.push(input);
      const refused = answer(input);
      if (refused) return refused;
      const { n } = input.attempt;
      const label = `${n}`.repeat(16);
      const address = `${input.harness}#${label}`;
      own(n, { v: 1, address, peer: input.harness, harness: input.harness, label, session: label, project: fixture.project, attempt: input.attempt, place: input.place, status: "running", approvals: [], cwd: join(fixture.stateDir, "wt-" + n), ...onStart(input) });
      fixture.threads[0].sessions.push(address);
      return { status: 201, body: { session: address } };
    },
  };
  const runner = () => new Proxy(real, { get: (target, name) => target[name] ?? (name === "then" ? undefined : async () => ({ status: 200, body: {} })) });
  const socket = join(bin, "runner.sock");
  writeFileSync(socket, "");
  const env = { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"), TEMMO_OPENSHELL_SANDBOX: "dev-box", TEMMO_RUNNER_SOCKET: socket, ...(boxes ? { TEMMO_BUILDER_NODE: "none", TEMMO_BUILDER_GIT: "none", TEMMO_BUILDER_GIT_CORE: "none", TEMMO_BUILDER_ONCEBITTEN: "none" } : {}) };
  fixture = await phoneFixture({ threads: 3, gitRepo: true, peers: "claude,codex", env, runner, models: async () => ({ claude: ["opus", "sonnet"], codex: ["gpt-5"] }), ...extra });
  t.after(() => fixture.close());
  Object.assign(fixture.threads[0], { title: "Make search fast", sessions: [], leadSession: undefined, branch: "main", helpers: undefined });
  const root = join(dirname(fixture.stateDir), fixture.project);
  execFileSync("git", ["branch", "release/2.0"], { cwd: root });
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), "{}");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage(context);
  await page.addInitScript(theme => localStorage.setItem("theme", theme), context.colorScheme || "dark");
  const problems = [];
  page.on("pageerror", error => problems.push(error.message));
  const world = {
    fixture, page, starts, closed, own, root, problems, cfg,
    /** Puts attempt n's work where a sandboxed turn's save leaves it: a worktree of its base, and a commit under its saved ref. */
    work: (n, files) => saveWorkOf({ root, cwd: records.get(n).cwd, label: records.get(n).label, base: starts.find(start => start.attempt.n === n).base, files }),
    /** Starts these agents on one task and waits until each has a card at work. */
    begin: async (task, agents = 2) => {
      await world.compose();
      await page.getByRole("textbox", { name: "Prompt" }).fill(task);
      for (let n = 1; n < agents; n++) await page.getByRole("button", { name: "Add another agent" }).click();
      await page.getByRole("button", { name: `Start ${agents} agents` }).click();
      await page.locator(`[data-attempt="${agents}"][data-phase="working"]`).waitFor();
    },
    /** Ends attempt n's turn as the runner records it. */
    finish: (n, outcome = "success", text = "") => own(n, { status: "idle", lastReport: { outcome, text, at: Date.now() } }),
    /** Ends the reviewer's turn with an answer about two attempts; `texts` and `pick` name attempts by number. */
    review: async ({ rows, pick, why, instead }) => {
      await until(() => records.has(0) && readComparison(cfg(), fixture.threads[0].id)?.review?.state === "running");
      const { order } = readComparison(cfg(), fixture.threads[0].id).review;
      const letters = order.map((n, index) => ["ABC"[index], n]);
      const letter = Object.fromEntries(letters.map(([name, n]) => [n, name]));
      const named = text => text.replace(/\{(\d)\}/g, (_all, n) => `{${letter[n]}}`);
      const differences = rows.map(([what, ...cells]) => ({ what, ...Object.fromEntries(letters.map(([name, n]) => [name, cells[n - 1]])) }));
      world.finish(0, "success", JSON.stringify({ differences, pick: letter[pick] ?? "none", why: named(why), instead: named(instead) }));
    },
    shot: async name => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, name + ".png") }); } },
    compose: async () => {
      await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
      await page.getByRole("button", { name: "New thread in " + fixture.project }).first().click();
      await page.getByRole("heading", { name: "New thread", exact: true }).waitFor();
    },
    overflow: () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  };
  return world;
}

/** Commits files over base, or over the work already there, in a detached worktree at cwd and points the session's saved ref at the commit, which it returns. */
export function saveWorkOf({ root, cwd, label, base, files }) {
  const git = (...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  if (!existsSync(cwd)) execFileSync("git", ["worktree", "add", "-q", "--detach", cwd, base], { cwd: root });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "work");
  const sha = git("rev-parse", "HEAD");
  git("update-ref", "refs/temmo/saved/" + label, sha);
  return sha;
}
