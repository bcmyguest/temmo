// The watched threads as the server last said, with the operator's unsaved taps shown over them.

type Tap = { on: boolean };
type Server = {
  read: (project: string) => Promise<string[]>;
  /** Stores one watch and resolves whether the thread is watched now. */
  save: (project: string, thread: string, on: boolean) => Promise<boolean>;
  /** Resolves once push is on; rejects with the line that says why not. */
  push: () => Promise<void>;
};

export function createWatches({ read, save, push }: Server) {
  const known = new Map<string, Set<string>>();
  // The newest tap per thread, until its save ends.
  const taps = new Map<string, Tap>();
  // The last save per thread; the next one starts after it, so saves arrive in the order of the taps.
  const saving = new Map<string, Promise<void>>();
  // Ended saves per project: a read that one of them overtook is stale.
  const ended = new Map<string, number>();
  const subscribers = new Set<() => void>();
  let enabling: Promise<void> | undefined;

  const keyOf = (project: string, thread: string) => project + "\n" + thread;
  function emit() { for (const notify of subscribers) notify(); }

  async function load(project: string): Promise<void> {
    const before = ended.get(project);
    const threads = await read(project);
    if (ended.get(project) !== before) return load(project);
    known.set(project, new Set(threads));
    emit();
  }

  async function store(project: string, thread: string, on: boolean) {
    const end = () => { ended.set(project, (ended.get(project) || 0) + 1); };
    try {
      const watching = await save(project, thread, on).finally(end);
      const threads = new Set(known.get(project));
      if (watching) threads.add(thread); else threads.delete(thread);
      known.set(project, threads);
    } catch (error) {
      // The answer may be what got lost, so ask what the server holds.
      load(project).catch(() => {});
      throw error;
    }
  }

  return {
    load,
    subscribe(notify: () => void) { subscribers.add(notify); return () => { subscribers.delete(notify); }; },
    loaded: (project: string) => known.has(project),
    /** The projects with a watch the server knows of. */
    watching: () => [...known].filter(([, threads]) => threads.size).map(([project]) => project),
    /** What the button shows: the unsaved tap, else the server's last word. */
    has: (project: string, thread: string) => taps.get(keyOf(project, thread))?.on ?? known.get(project)?.has(thread) ?? false,
    /** Shows the tap at once, then saves it. Resolves false when a newer tap replaced it; rejects, reverted, when it is refused or not saved. */
    async set(project: string, thread: string, on: boolean): Promise<boolean> {
      const key = keyOf(project, thread);
      const tap: Tap = { on };
      const newest = () => taps.get(key) === tap;
      taps.set(key, tap);
      emit();
      try {
        // No await before push(): the browser's permission prompt needs the tap. Taps share a setup that still runs.
        if (on) await (enabling ??= push().finally(() => { enabling = undefined; }));
        if (!newest()) return false;
        const turn = (saving.get(key) ?? Promise.resolve()).then(() => newest() ? store(project, thread, on) : undefined);
        saving.set(key, turn.catch(() => {}));
        await turn;
        return newest();
      } catch (error) {
        if (!newest()) return false;
        throw error;
      } finally {
        if (newest()) { taps.delete(key); emit(); }
      }
    },
  };
}
