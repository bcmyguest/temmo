// A failed UI verify names its cause in the deploy line, without tokens, query strings or text from the page.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { verifyFailure } from "../lib/deploy-verify.ts";
import { deploy } from "../lib/land-cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Playwright prints no error class first, and dims its call log.
const TIMEOUT = `locator.click: Timeout 30000ms exceeded.
Call log:
\u001b[2m  - waiting for getByRole('button', { name: 'Home' })
    - locator resolved to <button>private message text</button>\u001b[22m

    at checkOperatorWorkflow (file:///srv/tree/tools/smoke-ui.mjs:142:20)
    at file:///srv/tree/tools/smoke-ui.mjs:627:34 {
  name: 'TimeoutError'
}
`;
const PAGE = `note: skipped 502 http://127.0.0.1:8795/api/pr-flow (gh CLI not installed)
500 http://127.0.0.1:8795/api/threads?token=abc123&project=x#frag
pageerror: Cannot read properties of undefined (reading 'id')
Failed to load resource: the server responded with a status of 500 ()
private console output
text: private page text
`;

test("a thrown check gives its error, what it waited for and its line", () => {
  assert.equal(verifyFailure({ status: 1, stdout: "", stderr: TIMEOUT }, []),
    "UI verify exited 1: locator.click: Timeout 30000ms exceeded. waiting for getByRole('button', { name: 'Home' }) (smoke-ui.mjs:142)");
});

test("errors the page raised are listed; other console output is only counted", () => {
  assert.equal(verifyFailure({ status: 1, stdout: PAGE, stderr: "" }, []),
    "UI verify exited 1: 500 http://127.0.0.1:8795/api/threads; pageerror: Cannot read properties of undefined (reading 'id'); Failed to load resource: the server responded with a status of 500 (); 1 other console error");
});

test("an assertion leaves out the values it compared, a known secret is masked and the line is cut", () => {
  const values = "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n+ actual - expected\n\n+ 'private a'\n- 'private b'\n\n    at check (file:///t/tools/smoke-ui.mjs:9:1) {\n  actual: 'private a'\n}\n";
  assert.equal(verifyFailure({ status: 1, stdout: "", stderr: values }, []), "UI verify exited 1: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: (smoke-ui.mjs:9)");
  const seed = "seeded-secret-value";
  const long = verifyFailure({ status: 1, stdout: `pageerror: ${seed} ${"x".repeat(900)}\ntext: a\n`, stderr: "" }, [seed]);
  assert.match(long, /^UI verify exited 1: pageerror: \[redacted\] x+…$/);
  assert.ok(long.length <= 320, String(long.length));
});

test("a path under the home folder starts with ~; a longer folder name is not cut", (t) => {
  const home = tempDir(t, "deploy-verify-home-");
  const failed = (file) => verifyFailure({ status: 1, stdout: "", stderr: `Error: ENOENT: no such file or directory, open '${file}'\n    at open (node:fs:1:1)\n` }, [], home);
  assert.equal(failed(join(home, ".config", "x")), "UI verify exited 1: Error: ENOENT: no such file or directory, open '~/.config/x'");
  assert.equal(failed(home), "UI verify exited 1: Error: ENOENT: no such file or directory, open '~'");
  assert.equal(failed(`${home}2/x`), `UI verify exited 1: Error: ENOENT: no such file or directory, open '${home}2/x'`);
});

test("a verify that says nothing keeps the bare exit code", () => {
  assert.equal(verifyFailure({ status: 1, stdout: "no errors\ntext: private\n", stderr: "" }, []), "UI verify exited 1");
});

test("the deploy prints, records and publishes the cause", async (t) => {
  const root = tempDir(t, "deploy-verify-errors-");
  const host = join(root, "host");
  mkdirSync(join(host, "lib"), { recursive: true });
  writeFileSync(join(host, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  const env = { HOME: root, TEMMO_STATE_DIR: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_RUNNER_SOCKET: join(root, "none.sock") };
  let head = "1".repeat(40);
  const run = async (file, argv) => {
    if (file === "git" && argv[0] === "merge") head = "2".repeat(40);
    if (file === "git" && argv[0] === "symbolic-ref") return { status: 0, stdout: "main\n", stderr: "" };
    if (file === "git" && argv[0] === "rev-parse") return { status: 0, stdout: `${head}\n`, stderr: "" };
    if (String(argv[0]).endsWith("verify-ui.mjs")) return { status: 1, stdout: "", stderr: TIMEOUT };
    return { status: 0, stdout: "", stderr: "" };
  };
  let output = "";
  const published = [];
  const sink = { write: (m) => { output += m; } };
  const status = await deploy([], { env, run, hostCheckout: host, npm: ["npm"], nodePath: "/usr/bin/node", inflight: async () => [], out: sink, err: sink, publish: async (line) => { published.push(line); } });
  assert.equal(status, 1);
  assert.match(output, /^failed: UI verify exited 1: locator\.click: .*\(smoke-ui\.mjs:142\)\n$/);
  assert.equal(JSON.parse(readFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), "utf8")).line, output.trim());
  assert.deepEqual(published, [output.trim()]);
});
