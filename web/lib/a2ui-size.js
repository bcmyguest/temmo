// The caps on agent-sent A2UI data before the page hands it to @a2ui/web_core's bundled zod copy: one huge
// message must not be able to exhaust the page's memory in validation. Checked without zod, on the operations.
export const MAX_JSON_BYTES = 256 * 1024;
export const MAX_ARRAY_ENTRIES = 2_000;

/**
 * True when the data is over either cap: more than MAX_JSON_BYTES of JSON text, or more than MAX_ARRAY_ENTRIES
 * entries in any one array, nested arrays included. The walk uses an explicit stack, so deep nesting cannot
 * overflow the call stack; data JSON.stringify cannot serialize at all counts as over the cap.
 */
export function exceedsCap(value) {
  const stack = [value];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      if (node.length > MAX_ARRAY_ENTRIES) return true;
      for (const item of node) stack.push(item);
    } else if (node !== null && typeof node === "object") {
      for (const key of Object.keys(node)) stack.push(node[key]);
    }
  }
  let json;
  try { json = JSON.stringify(value); } catch { return true; }
  // UTF-8 bytes never fall below the code-unit count, so an over-long string is over the cap without encoding.
  if (json.length > MAX_JSON_BYTES) return true;
  return new TextEncoder().encode(json).length > MAX_JSON_BYTES;
}