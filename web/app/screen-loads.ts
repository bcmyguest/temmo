// The parts of the app that load apart from the start: a screen's script comes when it is first shown, or once the page is quiet.
export const LOADS = {
  conversation: () => import("./conversation"),
  composer: () => import("./new-session"),
  tasks: () => import("./tasks"),
  decisions: () => import("./decisions"),
  teams: () => import("./patterns-page"),
  settings: () => import("./settings-page"),
  projects: () => import("./projects-page"),
  progress: () => import("./progress-feed"),
  history: () => import("./compactions"),
  compare: () => import("./compare-view"),
  panel: () => import("./session-panel"),
  subagents: () => import("./subagent-list"),
  projectInfo: () => import("./project-info"),
  openRepo: () => import("./open-repo"),
};
export type Part = keyof typeof LOADS;
export type Parts = { [P in Part]: Awaited<ReturnType<(typeof LOADS)[P]>> };

// What a screen shows first. Home and the lists need nothing more than the start.
const FIRST = { project: "conversation", session: "conversation", thread: "conversation", tasks: "tasks", inbox: "decisions",
  patterns: "teams", settings: "settings", projects: "projects", progress: "progress", compactions: "history" } satisfies Record<string, Part>;
// What a tab named in the address adds to it.
const TAB = { raw: ["panel"], diff: ["panel"], pr: ["panel"], tasks: ["panel", "tasks"], subagents: ["panel", "subagents"],
  compare: ["compare"], code: ["compare"], try: ["compare"] } satisfies Record<string, Part[]>;
const QUIET_MS = 5_000;

const loaded: Partial<Parts> = {};
const opensOn = (level: string): level is keyof typeof FIRST => level in FIRST;
const opensTab = (tab: string): tab is keyof typeof TAB => tab in TAB;

/** The part if it is here already, so a screen drawn again has no gap. */
export const partOf = <P extends Part>(part: P) => loaded[part];

export async function loadPart<P extends Part>(part: P) {
  const found = await LOADS[part]() as Parts[P];
  loaded[part] = found;
  return found;
}

/** Starts the scripts of the screen this level and tab open on; the screen itself says so when that fails. */
export function loadFirst(level: string | null, tab: string | null) {
  const parts: Part[] = [...(level && opensOn(level) ? [FIRST[level]] : []), ...(tab && opensTab(tab) ? TAB[tab] : [])];
  for (const part of parts) loadPart(part).catch(() => {});
}

const quiet = () => new Promise<void>(done => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => done(), { timeout: QUIET_MS }); else setTimeout(done, QUIET_MS);
});

/** Fetches every other part, one per quiet moment, so opening a screen waits for no script. */
export async function warmParts() {
  for (const part of Object.keys(LOADS) as Part[]) {
    if (loaded[part]) continue;
    await quiet();
    await loadPart(part).catch(() => {});
  }
}
