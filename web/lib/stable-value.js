import { useRef } from "react";

/** The value from the render that last changed its JSON, so memos keyed on it hold while the content holds. */
export function useStable(value) {
  const seen = useRef({ json: "", value });
  const json = JSON.stringify(value);
  if (seen.current.json !== json) seen.current = { json, value };
  return seen.current.value;
}
