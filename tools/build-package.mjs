#!/usr/bin/env node
/** Builds dist/: the package with the same paths, code compiled by tsc and no .ts imports. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packPluginCopy } from "../lib/plugin-copy.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const TS_SPECIFIER = /(["'])(\.{1,2}\/[^"'\n]*\.ts)\1/g;
const SCANNED = /\.(mjs|js|cjs|jsx|tsx)$/;

// A source tsc did not compile would vanish from the package, and the web app could then not be built from it.
const removeTs = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    // Next compiles web/app itself, its .ts files like its .tsx ones.
    if (entry.isDirectory()) { if (p !== path.join(dist, "web", "app")) removeTs(p); }
    else if (entry.name.endsWith(".ts")) {
      if (!entry.name.endsWith(".d.ts") && !fs.existsSync(p.replace(/\.ts$/, ".js"))) throw new Error(`${path.relative(dist, p)} was not compiled: add it to tsconfig.build.json`);
      fs.rmSync(p);
    }
  }
};

/** Returns "file: specifier" for each relative .ts import left under dir. */
export function findTsSpecifiers(dir) {
  const found = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (SCANNED.test(entry.name)) {
        for (const m of fs.readFileSync(p, "utf8").matchAll(TS_SPECIFIER)) found.push(`${path.relative(dir, p)}: ${m[2]}`);
      }
    }
  };
  walk(dir);
  return found;
}

/** Returns pkg with each dependency at the exact version lock holds; no npm-shrinkwrap.json, because npm 12 ignores it and npm 11 installs every platform's binaries from it. */
export function pinDependencies(pkg, lock) {
  const dependencies = {};
  for (const name of Object.keys(pkg.dependencies)) {
    const entry = lock.packages[`node_modules/${name}`];
    if (!entry) throw new Error(`package-lock.json has no ${name}: run npm install`);
    dependencies[name] = entry.name ? `npm:${entry.name}@${entry.version}` : entry.version;
  }
  return { ...pkg, dependencies };
}

function main() {
  // Copy every "files" entry first; tsc then overwrites the compiled .mjs files.
  packPluginCopy(root, dist);
  execFileSync(path.join(root, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.build.json"], { cwd: root, stdio: "inherit" });
  removeTs(dist);
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
  fs.writeFileSync(path.join(dist, "package.json"), `${JSON.stringify(pinDependencies(read("package.json"), read("package-lock.json")), null, 2)}\n`);
  const bad = findTsSpecifiers(dist);
  if (bad.length) throw new Error(`dist still imports .ts modules:\n${bad.join("\n")}`);
  console.log(`dist: package at ${dist}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
