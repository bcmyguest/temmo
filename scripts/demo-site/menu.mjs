// Answers for the pages that read a runner, GitHub, a git remote or a sign-in; the recorded workspace has none of them.
import { API, PROJECT } from "./checkouts.mjs";

const MINUTE = 60_000;
const DAY = 24 * 60;

/** Recorded-answer bodies by request path; at maps minutes ago to epoch ms. */
export function menuAnswers(at) {
  const iso = minutes => new Date(at(minutes)).toISOString();
  const run = (name, minutes, seconds) => ({ id: `${name}-${minutes}`, status: "SUCCESS", scheduledTime: iso(minutes), startedAt: at(minutes), finishedAt: at(minutes) + seconds * 1000 });
  const jobs = [
    { name: "nightly-tests", every: DAY, project: PROJECT, command: ["npm", "test"], runs: [[9 * 60, 184], [9 * 60 + DAY, 179], [9 * 60 + 2 * DAY, 191]] },
    { name: "link-check", every: 6 * 60, project: API, command: ["npm", "run", "docs:links"], runs: [[2 * 60, 22], [8 * 60, 21], [14 * 60, 24]] },
  ];
  const runsOf = job => job.runs.map(([minutes, seconds]) => run(job.name, minutes, seconds));
  const lesson = (cue, text, evidence, days, seen) => ({ cue, lesson: text, evidence, at: at(days * DAY), lastAt: at(DAY), seen });
  const lessons = {
    [PROJECT]: [
      { harness: "claude", lessons: [lesson("a layout change to a settings page", "Take a picture at 360 px before you ask for review.", "The save bar was hidden behind the tab bar on a small phone.", 6, 3)] },
      { harness: "codex", lessons: [lesson("new text in more than one language", "Check the longest translation first, usually German.", "Two German messages wrapped onto a third line.", 4, 2)] },
    ],
    [API]: [{ harness: "all", lessons: [lesson("a test that compares times", "Compare seconds until the reset, not a date.", "The rate limit test failed when the clock passed a full second.", 3, 2)] }],
  };
  return {
    "/api/auth/me": { enabled: true, user: { login: "harbor-demo" } },
    "/api/schedules": { status: "up", configError: null, schedules: jobs.map(({ name, every, project, command, runs }) => ({ name, everyMs: every * MINUTE, cwd: "/work/" + project, command,
      nextRun: iso(runs[0][0] - every), last: { status: "SUCCESS", scheduledTime: iso(runs[0][0]) } })) },
    ...Object.fromEntries(jobs.map(job => [`/api/schedules?runs=${job.name}`, runsOf(job)])),
    "/api/lessons": { project: PROJECT, harnesses: lessons[PROJECT] },
    ...Object.fromEntries(Object.entries(lessons).map(([project, harnesses]) => [`/api/lessons?project=${project}`, { project, harnesses }])),
    ...Object.fromEntries(Object.entries(lessons).map(([project, harnesses]) => [`/api/lessons?count=1&project=${project}`, { project, total: harnesses.reduce((sum, each) => sum + each.lessons.length, 0) }])),
    "/api/concurrency": { file: "/work/.config/temmo/defaults.json", exists: true, limits: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} }, set: [], spawn: { children: 4, depth: 2 }, problems: [], queued: [] },
    "/api/repos": { home: "/work", githubError: null, local: [], github: [
      { repo: "example/harbor-docs", pushedAt: iso(3 * 60), local: null, mission: null },
      { repo: "example/harbor-mobile", pushedAt: iso(2 * DAY), local: null, mission: null },
    ] },
    ...Object.fromEntries([PROJECT, API].map(id => [`/api/project-info?project=${id}`, { id, name: "", root: "/work/" + id, remote: `https://github.com/example/${id}.git`, branch: "main" }])),
  };
}
