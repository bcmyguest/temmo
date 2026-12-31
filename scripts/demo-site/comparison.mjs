// The demo's finished comparison: two agents did one task, the checks ran on both, and a reviewer suggests one. It writes the records the runner and the server write, so the app computes every card and row.
import { AGENTS } from "./script.mjs";

export const COMPARED = "th_00000000000000a8";
const COMMANDS = ["npm ci", "npm run lint", "npm test"];
const ATTEMPTS = ["noteFirst", "noteSecond"];
const FINISHED = 21;
const LINT = "src/catalog/card.tsx\n  4:20  error  Unexpected magic number: 5  no-magic-numbers\n\n1 problem (1 error, 0 warnings)";
// Per attempt, in the order of COMMANDS: [exit code, seconds, output].
const RUNS = [
  [[0, 14, "added 312 packages in 13s"], [0, 6, ""], [0, 9, "Tests  34 passed (34)"]],
  [[0, 15, "added 312 packages in 14s"], [1, 6, LINT], [0, 9, "Tests  32 passed (32)"]],
];
// Each row: the difference, then what each attempt does.
const DIFFERENCES = [
  ["A product with no stock left", "The card says \"Sold out\".", "The card says \"Only 0 left\"."],
  ["When the note shows", "At 5 or fewer, a limit that has a name in the code.", "At 5 or fewer, a bare number inside the card."],
];

/** Stores the comparison, its sessions, its check results and its review in the project's state; at maps minutes ago to epoch ms. */
export async function writeCompared({ cfg, trees, address, at }) {
  const { saveCheckCommands, writeChecks } = await import("../../lib/attempt-checks.ts");
  const { writeComparison } = await import("../../lib/comparison.ts");
  const { runNames } = await import("../../lib/run-names.ts");
  const { writeOwned } = await import("../../lib/sessions/registry.ts");
  const agents = ATTEMPTS.map(key => ({ key, ...AGENTS[key], ...trees[AGENTS[key].tree] }));
  const names = runNames(agents.map(({ peer, fields }) => ({ harness: peer, model: fields.model })));
  const attempts = agents.map(({ key, peer, fields, branch, path, steps }, index) => {
    const n = index + 1, label = address[key].split("#")[1];
    const [, , text] = steps.findLast(([, kind]) => kind === "text");
    writeOwned(cfg, { label, address: address[key], peer, harness: peer, session: label, project: cfg.project, attempt: { of: COMPARED, n }, place: "openshell", cwd: path, model: fields.model,
      status: "idle", approvals: [], lastReport: { outcome: "success", text, at: at(FINISHED) } });
    return { n, harness: peer, model: fields.model, ...names[index], branch, state: "started", session: address[key] };
  });
  const commits = agents.map(({ commit }) => commit);
  saveCheckCommands(cfg, COMMANDS);
  for (const [index, runs] of RUNS.entries()) {
    writeChecks(cfg, COMPARED, { n: index + 1, commit: commits[index], commands: COMMANDS, state: "done", at: at(FINISHED - 2),
      runs: runs.map(([code, seconds, output], step) => ({ command: COMMANDS[step], result: code ? "failed" : "passed", code, output, ms: seconds * 1000 })) });
  }
  const [first, second] = names.map(({ name }) => name);
  writeComparison(cfg, {
    v: 1, thread: COMPARED, project: cfg.project, prompt: agents[0].task, base: agents[0].base, from: "main", createdAt: at(FINISHED + 9), attempts,
    review: { state: "done", at: at(FINISHED - 4), order: [2, 1], commits, past: [], result: {
      rows: DIFFERENCES.map(([label, ...cells]) => ({ label, cells: cells.map((text, index) => ({ n: index + 1, text })) })),
      pick: 1, why: `${first} handles a product that is sold out, while ${second} tells the buyer that 0 are left.`, instead: `Choose ${second} if sold-out products never reach this page.`,
    } },
  });
}
