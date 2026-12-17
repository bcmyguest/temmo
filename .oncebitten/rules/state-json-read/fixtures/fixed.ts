import { readFileSync } from "node:fs";
import { readJson } from "../store.ts";

export interface BuilderState { status: string; until?: number }

export function readState(paths: { state: string }): BuilderState {
  return readJson<BuilderState>(paths.state) ?? { status: "unknown" };
}

export function packageVersion(root: string): string {
  return JSON.parse(readFileSync(`${root}/package.json`, "utf8")).version;
}
