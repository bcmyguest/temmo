// The demo build fails at once, with the fix named, when no Chromium is found.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

const run = promisify(execFile);
const BUILD = fileURLToPath(new URL("../scripts/demo-site/build.mjs", import.meta.url));

test("a missing Chromium fails the demo build at once and names the fix", async (t) => {
  const out = join(tempDir(t, "temmo-demo-missing-"), "demo");
  const started = Date.now();
  await assert.rejects(run(process.execPath, [BUILD, out], { env: { ...process.env, CHROME_PATH: "/nonexistent/chromium" }, timeout: 60_000 }), error => {
    assert.notEqual(error.code, 0);
    assert.match(error.stderr, /no Chromium at \/nonexistent\/chromium: run npx playwright-core install chromium/);
    return true;
  });
  assert.ok(Date.now() - started < 30_000, "the failure exits within seconds");
});
