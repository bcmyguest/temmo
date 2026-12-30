// npm test runs each test file with --test-force-exit (scripts/run-tests.mjs): the file's process exits the moment
// its tests finish, even when a handle would keep the event loop alive. That exit can land while the runner's last
// result lines are still queued on stdout, so a file whose tests finish in one synchronous burst reports fewer
// tests than ran and the run still exits 0 (npm test saw 5,009 of 5,014 on the same code). node --test imports this
// module into every test file's process, so that exit waits for stdout and stderr to drain first.
const realExit = process.exit;
const pending = () => [process.stdout, process.stderr].some((stream) => stream && !stream.destroyed && stream.writableLength > 0);
// A pipe nobody reads would otherwise hold the exit forever; the deadline bounds the wait.
const FLUSH_DEADLINE_MS = 5_000;

if (process.env.NODE_TEST_CONTEXT) {
  process.exit = function exit(code) {
    if (!pending()) return realExit.call(process, code);
    const deadline = Date.now() + FLUSH_DEADLINE_MS;
    const flush = () => {
      if (!pending() || Date.now() >= deadline) realExit.call(process, code);
      else setImmediate(flush);
    };
    flush();
  };
}
