// A test home whose projects choose the project folder for a start, so a start names no place and needs no sandbox.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Sets startPlace to folder in the home's defaults.json, keeping any other key the test wrote there; returns its XDG_CONFIG_HOME. */
export function startInFolder(home) {
  const dir = path.join(home, ".config", "temmo");
  const file = path.join(dir, "defaults.json");
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}), startPlace: "folder" }));
  return path.join(home, ".config");
}
