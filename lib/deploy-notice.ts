// The deploy notice: temmo's own line to the operator channel, posted as a system message.
import { operatorConfigs } from "./mode.ts";
import { sendMessage, type Cfg } from "./messaging.ts";
import { passJs } from "./surfaces/types.ts";

/**
 * Publishes one deploy line to the operator channel: one copy per enabled operator config, on its
 * project's broadcast topic. The line travels as a system message from the operator address, the
 * way a compaction request or a pattern-run notice does, so readers show the system sender, never
 * the operator's words, and the notice counts as no operator message for read state, prompts or
 * waking agents. Old stored lines keep whatever sender they were posted with; nothing is rewritten.
 */
export async function publishToOperators(line: string, env: NodeJS.ProcessEnv): Promise<void> {
  // operatorConfigs keeps only enabled configs.
  const configs: Cfg[] = passJs(operatorConfigs(env));
  const sent = await Promise.allSettled(configs.map((cfg) =>
    sendMessage(cfg, "all", line, { system: true })));
  const refused = sent.filter((result) => result.status === "rejected");
  if (refused.length) throw Object.assign(new Error((refused[0].reason as Error).message), { delivered: sent.length - refused.length });
}
