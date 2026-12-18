// A repo's .harness/sandbox.Dockerfile at its base ref becomes the image every temmo sandbox create passes to --from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSandbox } from "../lib/sandbox.ts";
import { createSandbox } from "../lib/builder/stage.ts";
import { sandboxImageTag } from "../lib/sandbox-image.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const BASE = "localhost/openshell-sandbox:test-base";
const DOCKERFILE = "ARG BASE\nFROM ${BASE}\nRUN echo hi\n";
const LABELS = { "temmo.project": "demo" };
// A docker stand-in: logs argv, knows the tags in FAKE_DOCKER_IMAGES, and FAKE_DOCKER_FAIL makes builds print 30 lines and fail.
const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const env = process.env;
fs.appendFileSync(env.FAKE_DOCKER_LOG, JSON.stringify(args) + "\\n");
const images = () => (fs.existsSync(env.FAKE_DOCKER_IMAGES) ? fs.readFileSync(env.FAKE_DOCKER_IMAGES, "utf8").split("\\n") : []);
if (args[0] === "image" && args[1] === "inspect") process.exit(images().includes(args[2]) ? 0 : 1);
if (args[0] === "build") {
  fs.writeFileSync(env.FAKE_DOCKER_STDIN, fs.readFileSync(0));
  setTimeout(() => {
    if (env.FAKE_DOCKER_FAIL) {
      for (let i = 1; i <= 30; i++) console.log("step " + i);
      console.error("E: Unable to locate package python3.12");
      process.exit(1);
    }
    fs.appendFileSync(env.FAKE_DOCKER_IMAGES, args[args.indexOf("--tag") + 1] + "\\n");
    process.exit(0);
  }, 200);
} else process.exit(2);
`;

const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// A host repo whose origin/main optionally holds the Dockerfile, a gateway config naming BASE, a fake docker and openshell.
function lab(t, { dockerfile, images = [], fail = false } = {}) {
  const home = tempDir(t, "temmo-image-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "openshell"), { recursive: true });
  writeFileSync(path.join(home, ".config", "openshell", "gateway.toml"), `[openshell]\nx = 1\n\n[openshell.drivers.docker]\ndefault_image = "${BASE}"\n`);
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  if (dockerfile !== undefined) {
    mkdirSync(path.join(root, ".harness"));
    writeFileSync(path.join(root, ".harness", "sandbox.Dockerfile"), dockerfile);
    execFileSync("git", ["-C", root, "add", "."]);
  }
  execFileSync("git", ["-C", root, ...ID, "commit", "--quiet", "--allow-empty", "-m", "init"]);
  execFileSync("git", ["-C", root, "update-ref", "refs/remotes/origin/main", "HEAD"]);
  const docker = path.join(home, "docker");
  writeFileSync(docker, FAKE_DOCKER, { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_DOCKER_BIN: docker,
    FAKE_DOCKER_LOG: path.join(home, "docker.log"), FAKE_DOCKER_IMAGES: path.join(home, "images"), FAKE_DOCKER_STDIN: path.join(home, "stdin"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
    ...(fail ? { FAKE_DOCKER_FAIL: "1" } : {}),
  };
  writeFileSync(env.FAKE_DOCKER_IMAGES, images.map((i) => `${i}\n`).join(""));
  return { home, root, env, docker: () => lines(env.FAKE_DOCKER_LOG), creates: () => lines(env.FAKE_OPENSHELL_LOG).filter((a) => a[1] === "create") };
}
// The tag hashes the gateway base with the Dockerfile, so a new base rebuilds.
const tagOf = (text, base = BASE) => `localhost/temmo-sandbox-demo:${createHash("sha1").update(`${base}\n${text}`).digest("hex").slice(0, 12)}`;
const builds = (l) => l.docker().filter((a) => a[0] === "build");

test("a repo without .harness/sandbox.Dockerfile creates with the gateway default image and runs no docker", async (t) => {
  const l = lab(t);
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-a", labels: LABELS, root: l.root });
  assert.equal(l.creates().length, 1);
  assert.ok(!l.creates()[0].includes("--from"));
  assert.deepEqual(l.docker(), []);
});

test("a Dockerfile at origin/main is built with the hash tag and BASE, then passed to create --from", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE });
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-b", labels: LABELS, root: l.root });
  const tag = tagOf(DOCKERFILE);
  assert.deepEqual(builds(l), [["build", "--tag", tag, "--build-arg", `BASE=${BASE}`, "-"]]);
  assert.equal(readFileSync(l.env.FAKE_DOCKER_STDIN, "utf8"), DOCKERFILE);
  const create = l.creates()[0];
  assert.equal(create[create.indexOf("--from") + 1], tag);
});

test("the Dockerfile comes from origin/main, not the checkout's working tree", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE });
  writeFileSync(path.join(l.root, ".harness", "sandbox.Dockerfile"), "FROM lane-edit\n");
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-w", labels: LABELS, root: l.root });
  assert.equal(builds(l)[0][2], tagOf(DOCKERFILE));
});

test("an image docker already has is not rebuilt", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE, images: [tagOf(DOCKERFILE)] });
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-c", labels: LABELS, root: l.root });
  assert.deepEqual(builds(l), []);
  assert.ok(l.creates()[0].includes(tagOf(DOCKERFILE)));
});

test("a failed build rejects the create, naming the Dockerfile and the build's last lines", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE, fail: true });
  await assert.rejects(
    ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-d", labels: LABELS, root: l.root }),
    (error) => {
      assert.match(error.message, /\.harness\/sandbox\.Dockerfile/);
      assert.match(error.message, /Unable to locate package python3\.12/);
      assert.match(error.message, /step 30/);
      assert.doesNotMatch(error.message, /step 5\n/);
      return true;
    },
  );
  assert.deepEqual(l.creates(), []);
});

test("two concurrent creates for the same tag share one build", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE });
  await Promise.all([
    ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-e1", labels: LABELS, root: l.root }),
    ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-e2", labels: LABELS, root: l.root }),
  ]);
  assert.equal(builds(l).length, 1);
  assert.deepEqual(l.creates().map((c) => c[c.indexOf("--from") + 1]), [tagOf(DOCKERFILE), tagOf(DOCKERFILE)]);
});

test("ensureSandbox finds a registered project's root when the caller names none", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE });
  mkdirSync(path.join(l.home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(l.home, ".config", "temmo", "projects.json"), JSON.stringify([{ root: l.root, project: "demo" }]));
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: "box-f", labels: LABELS });
  assert.ok(l.creates()[0].includes(tagOf(DOCKERFILE)));
});

test("a builder's create reads the Dockerfile at its recorded base and passes --from", async (t) => {
  const l = lab(t, { dockerfile: DOCKERFILE });
  const base = execFileSync("git", ["-C", l.root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  execFileSync("git", ["-C", l.root, "rm", "--quiet", ".harness/sandbox.Dockerfile"]);
  execFileSync("git", ["-C", l.root, ...ID, "commit", "--quiet", "-m", "drop"]);
  execFileSync("git", ["-C", l.root, "update-ref", "refs/remotes/origin/main", "HEAD"]);
  await createSandbox({ openshell: OPENSHELL, env: l.env, name: "b-demo-1", policy: "/dev/null", labels: LABELS, root: l.root, ref: base });
  assert.ok(l.creates()[0].includes(tagOf(DOCKERFILE)));
});

test("a new gateway base image gives a new tag for the same Dockerfile", () => {
  assert.notEqual(sandboxImageTag("demo", DOCKERFILE, "base:a"), sandboxImageTag("demo", DOCKERFILE, "base:b"));
});
