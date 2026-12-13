/**
 * The benchmark manifest: merged tasks from the store that have a base SHA and a PR, each with the criteria a build was
 * judged against. A task is eligible when it is done, its review was accepted, its packet names a base commit, and a
 * progress line carries its merge number, as "(#236)" does on a landed task.
 */

export interface ManifestEntry { task: string; title: string; pr: number; base: string; criteria: string }
/** The task fields the manifest reads; the store holds more. */
export interface StoreTask {
  id: string;
  title: string;
  status?: string;
  detail?: string;
  brief?: string;
  progress?: Array<{ text?: unknown }>;
  review?: { commit?: string; base?: string; criteria?: string; decision?: { action?: string } };
}
export interface Manifest { entries: ManifestEntry[]; eligible: number; skipped: Record<string, number> }

const SHA = /^[0-9a-f]{40}$/;
const PR_REF = /\(#(\d+)\)/;
const DEFAULT_MAX = 30;

/** The PR number from the latest progress line that names one, else null. */
export function prNumberOf(task: Pick<StoreTask, "progress">): number | null {
  const lines = Array.isArray(task.progress) ? task.progress : [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = PR_REF.exec(String(lines[i]?.text ?? ""));
    if (m) return Number(m[1]);
  }
  return null;
}

function criteriaOf(task: StoreTask): string {
  const detail = task.detail?.trim() ?? "";
  if (detail) return detail;
  const criteria = task.review?.criteria?.trim() ?? "";
  if (criteria) return criteria;
  return (task.brief ?? "").trim().split(/\n\s*\n/)[0].trim();
}

/** Why a task cannot enter the manifest, or null when it can. */
function rejection(task: StoreTask, pr: number | null): string | null {
  if (task.status !== "done") return "not done";
  if (task.review?.decision?.action !== "accept") return "not accepted";
  if (!SHA.test(task.review?.base ?? "")) return "no base sha";
  if (pr === null) return "no pr";
  return null;
}

/** Eligible tasks in id order, capped at max; eligible counts all of them before the cap. */
export function buildManifest(tasks: StoreTask[], { max = DEFAULT_MAX }: { max?: number } = {}): Manifest {
  const skipped: Record<string, number> = {};
  const entries: ManifestEntry[] = [];
  for (const task of [...tasks].sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
    const pr = prNumberOf(task);
    const why = rejection(task, pr);
    if (why) { skipped[why] = (skipped[why] ?? 0) + 1; continue; }
    entries.push({ task: task.id, title: task.title, pr: pr as number, base: task.review?.base ?? "", criteria: criteriaOf(task) });
  }
  return { entries: entries.slice(0, max), eligible: entries.length, skipped };
}
