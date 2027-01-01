# temmo agent index

Temmo connects Claude Code, Codex, Grok, OpenCode 2 and pi sessions to a phone UI over a private, local message bus: agents post progress and questions, you answer, approve permission prompts, start new sessions and see every tool call as it happens. It gives the operator one place to run, watch and steer a team of coding agents from a phone. Messages stay on the machine and the tailnet; prompts and code go to each agent's model provider, push goes encrypted through a push service, and pull requests use GitHub.

Verify: `prek run --all-files` is the closest single local gate; CI (`.github/workflows/tests.yml`) also runs `npm run tlc`, lint, typecheck, the full `npm test` and `npm run build` (see [docs/development.md](docs/development.md)).

Test waits: poll a completion invariant until a deadline instead of a fixed sleep, see [Waiting for async work](docs/development.md#waiting-for-async-work).

This file is a map. Open the page that owns the task:

- Setup and testing: [docs/development.md](docs/development.md); runner tests wait on the published event, not idle: [Runner tests](docs/development.md#runner-tests); OpenShell sandbox code runs in a real sandbox before merge: [OpenShell sandbox testing](docs/development.md#openshell-sandbox-testing)
- Primitives catalog, read before adding or changing a building block; reuse what exists, read its adrs first: [.harness/primitives.yaml](.harness/primitives.yaml)
- Decisions: [docs/adr/](docs/adr/)
- Commit / push / PR / review: [.harness/stages/](.harness/stages/) (`commit.md`, `push.md`, `pr.md`, `review.md`)
- UI work: the `antislop-ui`, `antislop-layoutmobile`, `antislop-human` and `ui-sdk` skills; for ui-sdk read `node_modules/@ui-sdk/react/docs/llms.txt` first
- Child agents: [docs/threads.md#one-branch-per-thread](docs/threads.md#one-branch-per-thread)
- Specs: [docs/verification.md#tying-code-to-specs](docs/verification.md#tying-code-to-specs)

Hard rules. The oncebitten rules in `.oncebitten/rules/` enforce these for every agent in this repo:

- Never restart, stop or kill `temmo-bus`, `temmo-ui` or `temmo-runner`: it ends every running agent's turn; ask your parent or the operator (`no-service-restart`)
- Never push `main`; push your own branch, rebased onto `origin/main` (`no-push-main`)
- Back up a live config file under `~/.config/temmo/` to `<file>.bak-<unix time>` and report the file, the change and the backup path to your parent and the operator first (`live-config-backup`)
- Add new test files freely; change an existing test or golden only through a patch under `$CLAUDE_JOB_DIR/tmp/` (else `/tmp/dbg/tmp/`) that says why the old assertion is wrong, and report its path (`existing-test-patch`)
- Never hand-edit state temmo writes: `docs/feature-requests.md`, the task store `~/.local/share/temmo/tasks/*.json` or pattern runs under `~/.local/state/temmo/runner/pattern-runs/`; use `task_update`, `temmo task` or `temmo pattern`, or fix the code that wrote it (`no-hand-edit-feature-requests`, `no-shell-edit-feature-requests`)
- Tests never reach the operator's environment: run one file with `npm test -- <file>`, since plain `node --test` loads no scratch `HOME` ([Test isolation](docs/development.md#test-isolation)), give the code under test a scratch `HOME` from `tempDir` (`test-scratch-home`), keep the test gitconfig from `test/helpers/global-setup.mjs` (`test-git-hermetic`), and check `r.error` before asserting on a `spawnSync` of `node_modules/.bin/<tool>` (`test-spawn-check-error`)
- Tests make temp dirs with `tempDir(t, prefix)` from `test/helpers/tmp.mjs`, never a raw `mkdtempSync` (`test-temp-dir`); drop imports nothing uses (`no-unused-import`)
- Code that takes an `env` or `home` resolves the home directory from it, not `os.homedir()` (`home-from-env`)
- Never run `sudo`, `--no-verify` or a plain `git push --force`; ask the operator, fix what the hook reports, use `--force-with-lease` (`no-sudo`, `no-verify-bypass`, `no-force-push`)
- Run CI watches, poll loops and long sleeps in the background, or wait on the bus (`no-foreground-wait`)
- Tests wait for async work by polling a completion invariant until a deadline, never a bare fixed sleep (`test-fixed-sleep`)
- UI SDK components in `web/` are `.tsx` (`ui-sdk-in-tsx`); keep `web/tsconfig.json` extending the base (`web-tsconfig-extends`)
- `scripts/temmo-hook.mjs` imports only the gate's modules at top level (`hook-entry-light-imports`)
- Upload only temmo's own sandbox subtrees, never `/sandbox/home` or `/sandbox/tools` (`openshell-upload-subtree`); never write to the live `ai_collab` database or its `dbos` schema (`no-live-db-write`); run `npm ci` in a worktree instead of linking `node_modules` (`no-node-modules-symlink`)
- Supersede an ADR, never edit a merged one (`adr-supersede-not-edit`)
- Signal a process group with `signalGroup` from `lib/process.ts` (`signal-group-helper`); read state JSON with `readJson` from `lib/store.ts` or inside a `try` (`state-json-read`)
- Every sandbox env that sets `TEMMO_OWNED` spreads `toolListEnv(...)` (`sandbox-env-tool-list`); only `lib/workflows.ts` touches DBOS (`dbos-in-workflows-only`)

Working with the operator:

- Fix small things without asking: review nits and follow-ups, cleanups, docs fixes, and queuing the obvious next piece of work. Report what you did. Everything else goes back to asking: anything costly to reverse, that spends money, destroys data or another agent's work, changes scope, or that you are unsure is small.
- When the operator says to remember a rule or preference, add it to this file in a PR; keep `.temmo/memory/` for project facts.

Native subagents are off in this repo for every harness (checked-in `.claude/settings.json`, `.codex/config.toml`, `opencode.json`); use `spawn_agent`.

Load `antislop` on every session; add `antislop-code` when cleaning comments.

If `AGENTS.local.md` exists at the repo root, read it and follow it. It holds this machine's private notes and is not committed.
