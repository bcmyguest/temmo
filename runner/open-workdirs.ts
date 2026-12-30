import { claimableRecord, workdirName } from "../lib/sandbox-claims.ts";
import { boxKey } from "../lib/session-box.ts";
import { listOwned } from "../lib/sessions/registry.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records are JSON
type Json = any;

/** Per project, the workdirs of this harness's open sandbox sessions: at boot an idle one holds no claim until its restore runs. */
export function openWorkdirs(harness: string, configs: Iterable<Json>): Map<string, Set<string>> {
  const keep = new Map<string, Set<string>>();
  for (const cfg of configs) {
    for (const record of listOwned(cfg) as Json[]) {
      const work = workdirName(record.cwd || "");
      if (record.harness !== harness || !claimableRecord(record) || !work) continue;
      const key = boxKey(record.project, record.cwd);
      keep.set(key, (keep.get(key) ?? new Set()).add(work));
    }
  }
  return keep;
}
