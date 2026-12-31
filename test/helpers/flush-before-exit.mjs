// npm test runs node --test with --test-force-exit (scripts/run-tests.mjs): the runner and every test file's process call
// process.exit the moment their tests finish, while their last lines can still be queued on a stdout whose reader is
// behind. A file then reports fewer tests than ran (npm test saw 5,009 of 5,014), or the runner loses its summary, and
// both exit 0. Both processes load this module, so that exit waits for stdout and stderr to drain first.
const realExit = process.exit;
const pending = () => [process.stdout, process.stderr].some((stream) => stream && !stream.destroyed && stream.writableLength > 0);
// A pipe nobody reads would otherwise hold the exit forever; past the deadline the output is cut short, so the exit fails.
const FLUSH_DEADLINE_MS = 5_000;

// The arguments pass through as given: an explicit undefined would clear process.exitCode and turn a failed run into exit 0.
process.exit = function exit(...args) {
  if (!pending()) return realExit.apply(process, args);
  const deadline = Date.now() + FLUSH_DEADLINE_MS;
  const flush = () => {
    if (!pending()) realExit.apply(process, args);
    else if (Date.now() >= deadline) realExit.call(process, Number(args[0] ?? process.exitCode) || 1);
    else setImmediate(flush);
  };
  flush();
};
