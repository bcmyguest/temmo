"use client";
import { Badge } from "@ui-sdk/react";

/** The run's state as a small badge on the session card. */
export function RunState({ state }) {
  return <Badge tone={state === "failed" ? "danger" : "neutral"}>{state}</Badge>;
}
