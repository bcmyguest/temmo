// The key an answer carries, so the server can tell a repeat of a failed tap from a second answer.
type Json = Record<string, unknown>;

export const RESEND_KEY_HEADER = "x-temmo-resend-key";
const ANSWERS = new Set(["reply", "approve", "a2ui"]);

// Random hex; crypto.randomUUID is missing on a page served without HTTPS.
const freshKey = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, "0")).join("");

/** Keeps an answer's key while it is unknown whether the answer arrived; the same answer tapped again then carries it. */
export function createResendKeys() {
  const open = new Map<string, string>();
  // A surface stamps each tap with its time; the answer is the same without it.
  const same = (path: string, payload: Json) => path + JSON.stringify(payload, (name, value) => (name === "timestamp" ? undefined : value));
  return {
    keyFor(path: string, payload: Json) {
      if (!ANSWERS.has(path)) return "";
      const answer = same(path, payload);
      const key = open.get(answer) ?? freshKey();
      open.set(answer, key);
      return key;
    },
    /** status 0: no answer came. Below 500 the server settled it, so the next tap is a new answer. */
    settled(path: string, payload: Json, status: number) {
      if (status > 0 && status < 500 && ANSWERS.has(path)) open.delete(same(path, payload));
    },
  };
}

/** This page's keys. */
export const resendKeys = createResendKeys();
