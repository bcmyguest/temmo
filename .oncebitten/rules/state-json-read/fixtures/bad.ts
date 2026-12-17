import { readFileSync } from "node:fs";

export interface BuilderState { status: string; until?: number }

export function readState(paths: { state: string }): BuilderState {
  return JSON.parse(readFileSync(paths.state, "utf8"));
}
