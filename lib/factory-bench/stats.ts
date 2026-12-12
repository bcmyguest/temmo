/**
 * Paired statistics for comparing two factory arms over the same tasks (HarnessTax §3, §9.3). Each input is one paired
 * difference per task, in points for rates. A sign-flip test gives a two-sided p-value, a percentile bootstrap gives the
 * interval of the mean gap, Holm adjusts a family of p-values, and a gap is "similar" when its interval sits within
 * the band (plus or minus 10 points by default). Random draws use a seeded generator, so a result is reproducible.
 */

export interface Interval { lo: number; hi: number }
export interface Bootstrap extends Interval { mean: number }
export interface PairedGap { mean: number; ci: Interval; p: number; similar: boolean }

const EXACT_MAX = 20;
const EPS = 1e-9;

/** mulberry32: a small seeded generator returning values in [0, 1). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs: number[]): number => xs.reduce((sum, x) => sum + x, 0) / xs.length;

function requireValues(xs: number[]): void {
  if (!xs.length) throw new Error("no paired differences");
}

/**
 * Two-sided sign-flip p-value for the mean of paired differences. Up to 20 pairs are enumerated exactly; more use
 * seeded Monte Carlo with add-one smoothing so the p-value is never zero.
 */
export function signFlipP(diffs: number[], { seed = 1, samples = 100000 }: { seed?: number; samples?: number } = {}): number {
  requireValues(diffs);
  const n = diffs.length;
  const observed = Math.abs(mean(diffs));
  if (n <= EXACT_MAX) {
    const total = 2 ** n;
    let hits = 0;
    for (let mask = 0; mask < total; mask++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += (mask >> i) & 1 ? -diffs[i] : diffs[i];
      if (Math.abs(sum / n) >= observed - EPS) hits++;
    }
    return hits / total;
  }
  const rand = seeded(seed);
  let hits = 0;
  for (let k = 0; k < samples; k++) {
    let sum = 0;
    for (const d of diffs) sum += rand() < 0.5 ? -d : d;
    if (Math.abs(sum / n) >= observed - EPS) hits++;
  }
  return (hits + 1) / (samples + 1);
}

/** Percentile bootstrap interval of the mean, resampling the values with replacement. */
export function bootstrapCI(values: number[], { seed = 1, iterations = 10000, level = 0.95 }: { seed?: number; iterations?: number; level?: number } = {}): Bootstrap {
  requireValues(values);
  const n = values.length;
  const rand = seeded(seed);
  const means = new Array<number>(iterations);
  for (let k = 0; k < iterations; k++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[Math.floor(rand() * n)];
    means[k] = sum / n;
  }
  means.sort((a, b) => a - b);
  const alpha = (1 - level) / 2;
  const at = (q: number): number => means[Math.min(iterations - 1, Math.max(0, Math.round(q * (iterations - 1))))];
  return { lo: at(alpha), hi: at(1 - alpha), mean: mean(values) };
}

/** Holm step-down adjustment: the adjusted p-values, in the order given. */
export function holm(pvalues: number[]): number[] {
  const m = pvalues.length;
  const order = pvalues.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(m);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    out[i] = running;
  });
  return out;
}

/** Similar means the whole gap interval sits within the band: neither arm is ahead by more than the band. */
export function isSimilar(ci: Interval, band = 10): boolean {
  return ci.lo >= -band && ci.hi <= band;
}

/** The gap between two arms over paired tasks: its mean, bootstrap interval, sign-flip p-value and similarity. */
export function pairedGap(diffs: number[], opts: { seed?: number; band?: number; iterations?: number; samples?: number } = {}): PairedGap {
  const ci = bootstrapCI(diffs, opts);
  return {
    mean: ci.mean,
    ci: { lo: ci.lo, hi: ci.hi },
    p: signFlipP(diffs, opts),
    similar: isSimilar(ci, opts.band),
  };
}
