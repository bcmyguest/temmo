import fc from "fast-check";

/**
 * fc.assert with numRuns split over `lanes` side-by-side assertions, each on its own random seed: the total run count is
 * numRuns. makeProperty(lane) builds a lane's property. A given seed (FC_SEED) replays in one lane.
 */
export async function assertInLanes(makeProperty, { numRuns, lanes, ...params }) {
  const count = params.seed === undefined ? Math.min(lanes, numRuns) : 1;
  const share = (lane) => Math.floor(numRuns / count) + (lane < numRuns % count ? 1 : 0);
  // Every lane ends before the first failure is thrown, so none still runs when the test does.
  const results = await Promise.allSettled(Array.from({ length: count }, async (_, lane) => await fc.assert(makeProperty(lane), { ...params, numRuns: share(lane) })));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}
