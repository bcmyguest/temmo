// A fleet the size of the operator's: 7 projects, 600 idle sessions, 8 unread threads in 3 projects, and 11 open PRs of which one can land.
import { join } from "node:path";
import { sessionLabel } from "../../lib/config.ts";
import { writeState } from "../../lib/state.ts";
import { phoneFixture } from "../../tools/smoke-ui.mjs";

export const PROJECTS = ["billing-api", "docs-site", "mobile-app", "infra-tools", "data-pipeline"];
export const IDLE = 600, UNREAD = 8, PRS = 11;
const REASON = "auto-merge is off on this machine";

const thread = (index, project, title, minutes, unread) => {
  const at = Date.now() - minutes * 60_000;
  return { id: "th_" + String(index).padStart(16, "d"), project, title, sessions: ["claude#" + sessionLabel(project + "-lead")], leadSession: "claude#" + sessionLabel(project + "-lead"),
    status: "active", createdAt: at - 7200_000, updatedAt: at,
    ...(unread ? { events: [{ id: "post" + index, time: at, message: JSON.stringify({ v: 1, kind: "msg", from: "claude", session: sessionLabel(project + "-lead"), body: "Done." }) }] } : {}) };
};

export const pr = number => ({ number, title: "Old change " + number, url: "https://example.test/pull/" + number, branch: "feat/old-" + number, headSha: "a".repeat(40),
  additions: 10, deletions: 2, task: null, approved: number === 4, checks: number % 3 === 1 ? "success" : "failure", gate: { merge: false, reason: REASON },
  refusals: { auto: [REASON], direct: number === 4 ? [] : ["not approved"] }, project: "jev-debugger", repo: "acme/jev-debugger" });

/** The fixture's own "UI redesign" thread, unread and working, is the eighth. */
export async function fleetFixture() {
  const moreThreads = [
    ...Array.from({ length: UNREAD - 1 }, (_, index) => thread(index, PROJECTS[index % 3], "Unread change " + (index + 1) + " with a title longer than a phone row", 5 + index, true)),
    ...Array.from({ length: 30 }, (_, index) => thread(100 + index, PROJECTS[index % 5], "Settled change " + (index + 1), 90 + index, false)),
  ];
  const fixture = await phoneFixture({ homeSessions: true, threads: true, peers: "claude,codex,cursor,opencode", moreProjects: PROJECTS, moreThreads });
  for (let index = 0; index < IDLE; index++) {
    const project = [fixture.project, ...PROJECTS][index % 6], id = "claude#" + sessionLabel("idle-" + index);
    writeState(join(fixture.stateDir, project, "registry", id + ".json"), { id, sessionId: "idle-" + index, name: "Idle " + index, cwd: "/tmp", harness: "claude", seenAt: Date.now() - 3600_000 - index * 60_000 });
  }
  return { ...fixture, prs: Array.from({ length: PRS }, (_, index) => pr(index + 1)) };
}

/** Answers the PR list from the fixture, as gh would. */
export const routePrs = (page, fixture) => page.route(/\/api\/pr-flow(\?|$)/, route => route.fulfill({ json: {
  prs: fixture.prs, repos: [{ project: "jev-debugger", repo: "acme/jev-debugger", base: "main" }], enabled: false } }));
