// The second barrier that keeps tests off the operator's machine; the first is the scratch HOME of test/helpers/global-setup.mjs.
import { userInfo } from "node:os";
import path from "node:path";

// The node --test parent runs no test code, so it is not guarded; with --test-isolation=none it is the test process.
const parent = process.execArgv.includes("--test") && !process.execArgv.some((arg) => /test-isolation=none$/.test(arg));
const inTest = Boolean(process.env.NODE_TEST_CONTEXT) || (!parent && /\.test\.[cm]?js$/.test(process.argv[1] ?? ""));
const live = inTest ? liveDirs() : [];

/** The bus address when neither the env nor defaults.json names one: on the operator's machine, the live bus. */
export const DEFAULT_URL = "http://127.0.0.1:8794";
if (inTest) globalThis.fetch = refuseLiveBus(globalThis.fetch);

/** fetch that answers a request to the default bus with an error, so an env without TEMMO_URL never reaches the live one. */
function refuseLiveBus(send: typeof fetch): typeof fetch {
  const { port } = new URL(DEFAULT_URL);
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.port === port && /^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(url.hostname)) throw new Error(`A test reached the operator's live bus ${url.origin}. Run it with npm test -- <file>, and give the code an env whose TEMMO_URL names a fake bus.`);
    return send(input, init);
  };
}

/** The account's own config, state and data folders, from the password database: a changed HOME does not move them. */
function liveDirs(): string[] {
  let home: string;
  try { home = userInfo().homedir; } catch { return []; } // an account without an entry has no live folder
  return [[".config"], [".local", "state"], [".local", "share"]].map((rel) => path.join(home, ...rel));
}

/** Returns dir; while a test runs, throws when it is the operator's own config, state or data folder, or temmo's folder in it. */
export function refuseLive(dir: string): string {
  if (!live.length) return dir;
  const at = path.resolve(dir);
  const hit = live.some((base) => at === base || ["temmo", "ai-collab"].some((name) => at === path.join(base, name) || at.startsWith(path.join(base, name) + path.sep)));
  if (!hit) return dir;
  throw new Error(`A test reached the operator's live folder ${at}. Run it with npm test -- <file>, and give the code an env whose HOME and TEMMO_STATE_DIR are in a tempDir.`);
}
