// Thread topics are open only while someone reads the thread, so search fetches the posts of the others.
import { threadTopic } from "../../lib/config.ts";
import { maskCredentials } from "../../lib/redact.ts";
import type { Thread } from "../lib/thread-groups.ts";

type ArchivedProject = { cfg: { project: string }; hub: { archive(topic: string): Promise<void> }; threads: { list(): Thread[] } | null };

const PASS_MS = 60_000;
const GAP_MS = 5000;

/** Fetches each thread's posts once per newest post: on a timer, and before a search. */
export function createPostArchive(projects: () => Iterable<ArchivedProject>) {
  // The newest post time each thread topic was archived at.
  const archivedPosts = new Map<string, number>();
  let archiving: Promise<void> | null = null;
  let archivedAt = 0;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  async function run(): Promise<void> {
    for (const project of projects()) {
      for (const thread of project.threads?.list() ?? []) {
        const newest = Math.max(thread.lastPostAt ?? 0, thread.ownPostAt ?? 0);
        if (closed) return;
        if ((archivedPosts.get(thread.id) ?? -1) >= newest) continue;
        // An unreachable bus leaves the thread for the next pass.
        await project.hub.archive(threadTopic(project.cfg.project, thread.id)).then(() => archivedPosts.set(thread.id, newest), () => {});
      }
    }
  }

  function pass(): Promise<void> {
    if (archiving || Date.now() - archivedAt < GAP_MS) return archiving ?? Promise.resolve();
    archiving = run().catch(error => {
      console.error(maskCredentials(`temmo-ui: fetching thread posts for search failed: ${(error as Error).message}`));
    }).finally(() => { archiving = null; archivedAt = Date.now(); });
    return archiving;
  }

  function start(): void {
    void pass();
    timer ??= setInterval(pass, PASS_MS);
    timer.unref?.();
  }

  return { pass, start, close: () => { closed = true; clearInterval(timer); } };
}
