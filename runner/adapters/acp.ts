// General ACP adapter: one child per owned session for any agent the operator named in the registry (lib/acp-agents.ts).
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import { ACP_AGENTS_FILE, acpAgent, acpAgentsFile, type AcpAgent } from "../../lib/acp-agents.ts";
import { connect, type AcpConnection } from "../../lib/acp/connection.ts";
import {
  acpMcpServers, adoptConfig, cancelApprovals, cancelRun, handleNotify, handleRequest, modelsOf, respond, resumeMethod, setModel, startRun,
  supportedMcpServers, type AcpSession,
} from "../../lib/acp/session.ts";
import { ALLOW_HOST_AGENT_ENV } from "../../lib/agent-guard.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { NOTICE, permissionSettings } from "../contract.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- open options, records and ACP responses are JSON read field by field
type Json = any;
type Attached = { conn: AcpConnection; session: AcpSession };

const PROTOCOL_VERSION = 1;
const SETUP_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 60_000;
const SHUTDOWN_EXIT_WAIT_MS = 5_000;
// How long an interrupted run gets to end before its agent is killed; with the kill grace it fits the runner's 10 s close wait.
const CANCEL_GRACE_MS = 5_000;
const CLIENT = { name: "temmo-runner", version: "0" };
const BUS_MCP_SCRIPT = fileURLToPath(new URL("../../scripts/temmo-mcp.mjs", import.meta.url));
// Env the bus MCP server needs to find its config and project; secrets stay out of the ACP request.
const BUS_MCP_ENV = /^(HOME|PATH|XDG_[A-Z_]+|TEMMO_[A-Z0-9_]+)$/;
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|KEY/;
/** What every ACP agent's sessions can do; the rest is decided per session from the agent's `initialize` answer. */
export const ACP_CAPABILITIES = { steer: false, images: false, resume: "transcript", permissionModes: ["supervised", "full-access"], places: ["folder", "worktree"] } as const;

/** The bus MCP server an agent's session gets, as an ACP stdio server; a configured server named temmo replaces it. */
export function busMcpServer(name: string, env: Record<string, string>, project: string): Json {
  const vars = Object.entries(env).filter(([key]) => BUS_MCP_ENV.test(key) && !SECRET_ENV.test(key) && key !== "TEMMO_OWNED" && key !== "TEMMO_PEER" && key !== "TEMMO_PROJECT");
  const fixed = { TEMMO_PEER: name, ...(project ? { TEMMO_PROJECT: project } : {}) };
  return { name: "temmo", command: process.execPath, args: [BUS_MCP_SCRIPT, name], env: [...vars, ...Object.entries(fixed)].map(([key, value]) => ({ name: key, value: String(value) })) };
}

/** The adapter factory for one configured agent; its harness name is the agent's name. */
export function acpAdapter(agent: AcpAgent) {
  return (config: { env?: Record<string, string>; path?: string } = {}) => {
    const name = agent.name;
    const runnerEnv = config.env ?? {};
    const connections = new Set<AcpConnection>();

    // The agent's entry as the registry holds it now: the command is never taken from a start request or a record.
    function entry(): AcpAgent {
      const current = acpAgent(name, runnerEnv);
      if (!current) throw new Error(`${ACP_AGENTS_FILE} no longer names ${name}`);
      return current;
    }

    function commandOf(current: AcpAgent, env: Record<string, string>): string {
      const found = findExecutable(current.command, config.path ?? env.PATH ?? runnerEnv.PATH ?? "");
      if (!found) throw new Error(`${current.label}: ${current.command} is not an executable on the runner's PATH`);
      return found;
    }

    // Starts the agent's process and negotiates initialize; returns the session state.
    async function attach(spec: Json, ctx: Json): Promise<Attached> {
      const current = entry();
      const fullAccess = spec.permission?.force === true;
      if (!fullAccess && current.asks === false) throw new Error(`${name} runs tools without asking, so it has no supervised mode; start it in full-access`);
      // An agent that runs every tool unasked is the operator's choice per runner, as for the other harnesses.
      if (fullAccess && runnerEnv[ALLOW_HOST_AGENT_ENV] !== "1") throw new Error(`${name} full-access needs ${ALLOW_HOST_AGENT_ENV}=1 on the runner`);
      const env = { ...spec.env, ...current.env, TEMMO_OWNED: name };
      const session: AcpSession = {
        harness: name, title: current.label, sessionId: null, run: null, approvals: new Map(), tools: new Map(), closed: false, ctx,
        grants: new Set(Array.isArray(spec.grants) ? spec.grants : []), loading: false, configOptions: null, modelState: null, init: null,
        model: undefined, wanted: spec.model, env, cwd: spec.cwd, project: spec.project, mcpConfigured: spec.mcpServers, agent: current,
        // Questions still reach the operator: only a tool approval is answered here.
        autoAllow: () => (fullAccess ? "(full-access)" : ""),
        // Agents title every MCP call alike (OpenCode: "execute", kind other), so only a specific kind identifies what a grant covers.
        sessionGrant: (toolCall: Json) => typeof toolCall?.kind === "string" && toolCall.kind !== "" && toolCall.kind !== "other",
      };
      const conn = connect([commandOf(current, env), ...current.args], {
        name, env, cwd: spec.cwd,
        log: (line) => ctx.log(line),
        onRequest: (message) => handleRequest(session, conn, message),
        onNotify: (method, params) => handleNotify(session, method, params),
      });
      connections.add(conn);
      ctx.signal.addEventListener("abort", () => conn.kill(), { once: true });
      // A child that dies between turns must show the session offline, or later messages are accepted and lost.
      void conn.closed.then(() => {
        connections.delete(conn);
        if (!session.closed) ctx.exited?.(conn.dead?.message ?? `${current.label} exited`);
      });
      try {
        session.init = (await conn.request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: CLIENT,
        }, SETUP_TIMEOUT_MS)) ?? {};
        return { conn, session };
      } catch (error) {
        session.closed = true;
        drop(conn);
        throw error;
      }
    }

    // The connection stays in `connections` until its process is gone, so shutdown waits for it.
    function drop(conn: AcpConnection) {
      conn.kill();
    }

    const notice = (session: AcpSession, text: string) => session.ctx.emit({ type: EventType.CUSTOM, name: NOTICE, value: text });

    // The mcpServers of session/new, load and resume: the bus server, then the configured ones the agent can take.
    function mcpServersOf(session: AcpSession): Json[] {
      const extra = acpMcpServers(session.mcpConfigured);
      const all = [...(extra.some((s) => s.name === "temmo") ? [] : [busMcpServer(name, session.env, session.project)]), ...extra];
      const kept = supportedMcpServers(all, session.init?.agentCapabilities?.mcpCapabilities);
      for (const server of all) if (!kept.includes(server)) session.ctx.log(`${name}: MCP server ${server.name} dropped; the agent does not advertise ${server.type}`);
      // Copilot CLI 1.0.112 dropped a stdio server without `type`; OpenCode, Grok, Cursor and Copilot 1.0.129 accept it with one (probe 2026-12-23).
      return kept.map((server) => (server.type ? server : { type: "stdio", ...server }));
    }

    // A session/new that fails is most often a missing login: the agent's own login hints go into the error the start shows.
    function withLoginHint(session: AcpSession, error: Json): Json {
      const hints = (Array.isArray(session.init?.authMethods) ? session.init.authMethods : [])
        .map((m: Json) => [m?.name, m?.description].filter((part) => typeof part === "string" && part).join(": ")).filter(Boolean);
      if (hints.length) error.message = `${error.message}\nIf ${session.title} needs a login, log in with its own CLI first (${hints.join("; ").slice(0, 400)})`;
      return error;
    }

    // Opens a new native session, then applies the entry's mode and the model the start named.
    async function newSession({ conn, session }: Attached): Promise<void> {
      let created: Json;
      try {
        created = await conn.request("session/new", { cwd: session.cwd, mcpServers: mcpServersOf(session) }, SETUP_TIMEOUT_MS);
      } catch (error) {
        throw withLoginHint(session, error);
      }
      if (typeof created?.sessionId !== "string" || !created.sessionId) throw new Error(`${session.title} answered session/new without a sessionId`);
      session.sessionId = created.sessionId;
      adoptConfig(session, created);
      await applyMode(conn, session, created);
      if (session.wanted && session.wanted !== session.model) {
        if (!modelsOf(session).models.length) throw new Error(`${session.title} offers no model ${session.wanted}`);
        await setModel(session, conn, session.wanted);
      }
    }

    // The entry's mode through the `mode` config option, else session/set_mode. The mode may be what limits the agent, so a session never runs without it.
    async function applyMode(conn: AcpConnection, session: AcpSession, created: Json): Promise<void> {
      const mode = session.agent.mode;
      if (!mode) return;
      const option = (session.configOptions ?? []).find((o: Json) => o?.type === "select" && (o.category === "mode" || o.id === "mode"));
      // A select option lists values, or groups of values.
      const offered: string[] = option
        ? (option.options ?? []).flatMap((o: Json) => (Array.isArray(o?.options) ? o.options : [o])).map((o: Json) => o?.value)
        : (created?.modes?.availableModes ?? []).map((m: Json) => m?.id);
      const modes = offered.filter((id) => typeof id === "string" && id);
      if (!modes.includes(mode)) {
        throw new Error(`${session.title} has no mode ${mode} (it offers ${modes.length ? modes.join(", ") : "no modes"}); change or remove "mode" for ${name} in ${acpAgentsFile(runnerEnv)}`);
      }
      if (option) adoptConfig(session, await conn.request("session/set_config_option", { sessionId: session.sessionId, configId: option.id, value: mode }, TOOL_TIMEOUT_MS));
      else await conn.request("session/set_mode", { sessionId: session.sessionId, modeId: mode }, TOOL_TIMEOUT_MS);
    }

    function makeHandle({ conn, session }: Attached) {
      return {
        get nativeId() { return session.sessionId as string; },
        async send(input: Json) { return startRun(session, conn, input); },
        async interrupt() {
          const run = session.run;
          cancelRun(session, conn);
          // The runner's close waits for the run to end, so a run the agent never ends would keep its process on the host.
          if (run) setTimeout(() => { if (session.run === run) conn.kill(); }, CANCEL_GRACE_MS).unref();
        },
        async respond(interruptId: string, decision: Json) { respond(session, interruptId, decision); },
        async setModel(modelId: string) { await setModel(session, conn, modelId); },
        models() { return modelsOf(session); },
        resumeData() { return session.mcpConfigured === undefined ? {} : { mcpServers: session.mcpConfigured }; },
        async close() {
          if (session.closed) return;
          session.closed = true;
          if (session.run) conn.notify("session/cancel", { sessionId: session.sessionId });
          cancelApprovals(session);
          drop(conn);
        },
      };
    }

    // Runs the session setup; a failure ends the child, so no process outlives a refused start.
    async function opened(attached: Attached, setup: () => Promise<void>) {
      try {
        await setup();
        return makeHandle(attached);
      } catch (error) {
        attached.session.closed = true;
        drop(attached.conn);
        throw error;
      }
    }

    return {
      harness: name,
      capabilities: agent.asks === false ? { ...ACP_CAPABILITIES, permissionModes: ["full-access"] } : ACP_CAPABILITIES,

      /** Whether the registry still names the agent and its command resolves; nothing is run. */
      async available(env: Record<string, string> = {}) {
        try {
          const current = entry();
          return { ok: true, detail: `${current.label}: ${commandOf(current, env)}` };
        } catch (error) {
          return { ok: false, detail: (error as Error).message };
        }
      },

      async open(options: Json, ctx: Json) {
        const attached = await attach(options, ctx);
        return opened(attached, () => newSession(attached));
      },

      async resume(record: Json, ctx: Json, env: Record<string, string>) {
        // The runner strips TEMMO_* from a session's env, so the host allowance is read from the runner's own.
        const settings = permissionSettings(name, record.permissionMode, record.place, runnerEnv);
        if (settings.error) throw new Error(settings.error);
        const attached = await attach({
          project: record.project, cwd: record.cwd, permission: settings.settings, env, grants: record.grants,
          ...(record.resume?.mcpServers !== undefined ? { mcpServers: record.resume.mcpServers } : {}),
        }, ctx);
        const { conn, session } = attached;
        const method = resumeMethod(session);
        return opened(attached, async () => {
          if (!method) {
            // The agent keeps no reloadable session: the conversation goes on under a new native id, without the agent's memory of it.
            session.wanted = record.model;
            await newSession(attached);
            notice(session, `${session.title} cannot reload a session; it continues with a fresh context`);
            return;
          }
          session.sessionId = record.nativeId;
          session.model = record.model;
          session.loading = method === "session/load";
          let loaded: Json;
          try {
            loaded = await conn.request(method, { sessionId: record.nativeId, cwd: record.cwd, mcpServers: mcpServersOf(session) }, TOOL_TIMEOUT_MS);
          } finally {
            session.loading = false;
          }
          adoptConfig(session, loaded);
          // A new process starts in the agent's default mode, so the entry's mode is set again.
          await applyMode(conn, session, loaded);
        });
      },

      // An agent lists its models only inside a session (handle.models()).
      async listModels() { return []; },
      async listCommands() { return []; },

      async shutdown() {
        const exits = [...connections].map((conn) => conn.closed);
        for (const conn of connections) conn.kill();
        let timer!: NodeJS.Timeout;
        const cap = new Promise((resolve) => { timer = setTimeout(resolve, SHUTDOWN_EXIT_WAIT_MS); });
        await Promise.race([Promise.allSettled(exits), cap]);
        clearTimeout(timer);
      },
    };
  };
}
