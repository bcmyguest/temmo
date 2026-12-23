// MCP tool for dev server previews (lib/previews.ts): it only posts the card the operator taps.
import { PREVIEW_REASON_MAX, previewsEnabled, proposePreview } from "../previews.ts";
import { IDENTITY } from "./schema.ts";
import { passJs } from "./types.ts";
import type { Op } from "./ops.ts";

export const PREVIEW_OPS: Op[] = [
  {
    name: "propose_preview",
    description: "Offer the operator a preview of a dev server this session runs, on their phone. Give the local port the server listens on (loopback, started by this session and still attached to it). The operator gets a card; nothing is reachable until they open it, and you cannot open it yourself. The preview closes after an hour, when this session ends or when the server stops.",
    inputSchema: {
      type: "object", required: ["port", "reason", "session"], additionalProperties: false,
      properties: {
        port: { type: "integer", minimum: 1024, maximum: 65535, description: "The port the dev server listens on." },
        reason: { type: "string", minLength: 1, maxLength: PREVIEW_REASON_MAX, description: "One line telling the operator what to look at." },
        session: IDENTITY,
      },
    },
    surfaces: ["mcp"],
    needsSession: true,
    // A sandbox cannot read the host's setting; the host refuses the tap while previews are off.
    available: (env) => !env.TEMMO_BUILDER && !env.TEMMO_SANDBOX_OUT && (Boolean(env.OPENSHELL_SANDBOX) || previewsEnabled(env)),
    handler: (args, { cfg, env, host }) => proposePreview(cfg, passJs({ port: args.port, reason: args.reason }), { env, harness: host }),
  },
];
