import { MAX_ATTEMPTS } from "../web/lib/compare.ts";

// The pause between two starts, which a move that fails gives back.
export type StartGap = {
  /** Milliseconds until the next start may run; 0 or less when it may run now, as for the later attempts of a comparison already let in. */
  left(comparison?: string): number;
  /** Counts a start from now; holder names the move that may give it back, comparison the one whose attempts count as one start. */
  take(holder?: string, comparison?: string): void;
  /** Gives back what holder took, unless another start took the gap since. */
  release(holder: string): void;
};

export function createStartGap(gapMs: number, now: () => number): StartGap {
  let last = 0;
  let before = 0;
  let heldBy = "";
  // Attempts still to come, by comparison.
  const open = new Map<string, number>();
  return {
    left: (comparison = "") => (open.get(comparison) ? 0 : gapMs - (now() - last)),
    take(holder = "", comparison = "") {
      if (comparison) {
        const more = (open.get(comparison) ?? MAX_ATTEMPTS) - 1;
        if (more > 0) open.set(comparison, more);
        else open.delete(comparison);
      }
      before = last;
      last = now();
      heldBy = holder;
    },
    release(holder) {
      if (!holder || heldBy !== holder) return;
      last = before;
      heldBy = "";
    },
  };
}
