"use client";
import { RunStateBadge } from "@/components/run-state-badge";

/** The run's state as a small badge on the session card; the badge itself is a .tsx UI SDK component. */
export function RunState({ state }) {
  return <RunStateBadge state={state}/>;
}
