// The pause between two starts, which a move that fails gives back.
export type StartGap = {
  /** Milliseconds until the next start may run; 0 or less when it may run now. */
  left(): number;
  /** Counts a start from now; holder names the move that may give it back. */
  take(holder?: string): void;
  /** Gives back what holder took, unless another start took the gap since. */
  release(holder: string): void;
};

export function createStartGap(gapMs: number, now: () => number): StartGap {
  let last = 0;
  let before = 0;
  let heldBy = "";
  return {
    left: () => gapMs - (now() - last),
    take(holder = "") {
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
