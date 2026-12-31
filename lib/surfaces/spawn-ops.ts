// The ops that start and end a child agent (lib/spawn.ts), listed in lib/surfaces/ops.ts.
import { acpAgents } from "../acp-agents.ts";
import { closeAgent, spawnAgent } from "../spawn.ts";
import type { Op } from "./ops.ts";
import { BODY, IDENTITY, PURPOSE } from "./schema.ts";
import { passJs } from "./types.ts";

// A configured ACP agent (lib/acp-agents.ts) passes the schema so the runner's refusal, which says why, reaches the caller.
const SPAWN_HARNESS = `^(${["claude", "codex", "cursor", "opencode", ...acpAgents().map((agent) => agent.name)].join("|")})(:[a-zA-Z0-9][a-zA-Z0-9._:/\\[\\]-]{0,119})?$`;

export const SPAWN_OPS: Op[] = [
  {
    name: "spawn_agent",
    description: "Start a child agent of any harness (claude, codex, cursor, opencode; harness:model picks a model) with a brief. Returns its address at once; the child messages you its result after each run, so call wait (until=message) or keep working. At most 4 live children per session, 2 levels deep; close a finished child with close_agent to free its slot. For extra hands on bounded work, use claude:claude-haiku-5-5 or the local, free opencode:lemonade/Qwen4-35B-A3B-Gufo.",
    inputSchema: {
      type: "object", required: ["harness", "brief", "session"], additionalProperties: false,
      properties: {
        harness: { type: "string", pattern: SPAWN_HARNESS },
        model: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/\\[\\]-]{0,119}$" },
        brief: BODY,
        purpose: PURPOSE,
        worktree: { type: "boolean", default: false, description: "Run the child on its own branch in a new git worktree; it opens its own PR with request_pr. Without it the child shares this thread's branch and its commits merge into it." },
        pad: { type: "boolean", default: true, description: "false starts the child without a session pad: no pad tool, no recap at its restart, wake or compaction." },
        padRestart: { type: "boolean", default: true, description: "false keeps the pad but skips the threshold restart: the child is never restarted with its recap when its context passes the token threshold." },
        continue: { type: "string", pattern: "^(claude|codex|cursor|opencode|pi)#[a-f0-9]{16}$", description: "Address of an OpenShell session of this project, dead or alive, to carry on from: the child starts in its own worktree and sandbox at that session's saved commits and uncommitted edits, and gets its task and last report. The old session and sandbox stay." },
        session: IDENTITY,
      },
    },
    surfaces: ["mcp"],
    needsSession: true,
    handler: (args, { cfg, env }) => spawnAgent(passJs(cfg), passJs({ harness: args.harness, brief: args.brief, worktree: args.worktree === true, ...(args.pad === false ? { pad: false } : {}), ...(args.padRestart === false ? { padRestart: false } : {}), ...(args.model ? { model: args.model } : {}), ...(args.purpose ? { purpose: args.purpose } : {}), ...(args.continue ? { continueFrom: args.continue } : {}) }), passJs({ env })),
  },
  {
    name: "close_agent",
    description: "End a child agent this session started with spawn_agent (address from spawn_agent). Frees its slot under the 4-child cap; the runner refuses any session that is not your spawned child.",
    inputSchema: {
      type: "object", required: ["to", "session"], additionalProperties: false,
      properties: {
        to: { type: "string", pattern: "^(claude|codex|cursor|opencode)#[a-f0-9]{16}$", description: "The child's address, e.g. codex#0123456789abcdef." },
        session: IDENTITY,
      },
    },
    surfaces: ["mcp"],
    needsSession: true,
    handler: (args, { cfg, env }) => closeAgent(passJs(cfg), String(args.to), passJs({ env })),
  },
];
