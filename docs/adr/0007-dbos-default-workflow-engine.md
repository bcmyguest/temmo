# 0007. DBOS is the default workflow engine

- **Status**: Accepted
- **Date**: 2026-12-18
- **Decision**: Run the runner's workflows on DBOS Transact over Postgres by default. Do not default to the sqlite durable log: it stays an explicit opt-in, `TEMMO_WORKFLOW_ENGINE=sqlite` or `"workflowEngine": "sqlite"` in defaults.json. Keep both engines behind the one `Workflows` interface and one workflow context, as ADR 0006 requires. Do not add a method, an option or a context call to one engine only. Do not change `DBOS_APP_VERSION`: it stays `ai-collab-1`. `test/workflow-engine-parity.test.mjs` keeps enforcing the single-engine list below.
- **Single-engine features**: none.
- **Engine internals, not features**: the DBOS version guard (`TEMMO_DBOS_VERSION_GUARD`), the step-sequence golden (`test/dbos-step-sequences.test.mjs`), the `ai_collab.skipped` mirror of skipped ticks, and the sqlite replay check (`NonDeterminismError`). They keep each engine's own recovery correct, and callers never see them.
- **Why**: ADR 0006 kept both engines and left the default open. The operator chose DBOS (task `adr-one-workflow-engine`, part C). Postgres already runs for the bus store, so DBOS adds no service, and recovery from the Postgres-backed log is the default. Sqlite stays for branch-runner isolation (docs/CLAUDE.md) and for tests that need no Postgres. Alternatives: keep sqlite as the default, which leaves Postgres recovery off unless configured; or drop sqlite, which removes the isolation path. Removing sqlite is a separate task.
- **Revisit if**: a feature lands on the single-engine list, the bus stops needing Postgres, or the sqlite engine is removed.
