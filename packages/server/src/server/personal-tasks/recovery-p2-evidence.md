# Recovery P2 Evidence

Date: 2026-12-12.
Workspace: `/private/tmp/paseo-persona-parity-20261212`.

## Scope

Only `task-runs.ts`, `task-service.test.ts`, and this evidence file changed.
No shared files, protocol changes, commits, dependency installation, or daemon
operations. Existing unrelated changes are preserved.

## Cause And Fix

`PersonalTaskService.recover` records authorization failures as `uncertain`,
including claims that have never reserved a dispatch. Its next authorized recovery
calls `dispatch`, but `reserveDispatch` previously accepted only `claimed` runs.
The claim therefore remained `uncertain` with no `dispatchedAt`, and its todo
remained `waiting_user` despite authorization being restored.

Reservation now accepts `claimed` or `uncertain` active runs only when
`dispatchedAt` is absent. Authorization still precedes dispatch. Dependency and
active-run checks are unchanged, and reservation is committed before adapter
launch. A reserved attempt is never resent, including the ambiguous crash window
before the external call. Recovery error reporting and launch-key replay remain
unchanged.

## Regression Evidence

Both new tests use a real temporary SQLite file and the existing filesystem-backed
execution adapter with exclusive Agent-file creation.

- Never attempted: deny recovery twice, verify zero launches, no dispatch
  timestamp, and `waiting_user`; close and reopen SQLite; restore authorization
  and run competing recovery calls. The same run and Agent reach `running`, the
  error clears, and exactly one launch and one dispatch reservation are recorded.
  Further launch replay and recovery do not dispatch again.
- Already reserved: deny recovery, restore authorization, and recover repeatedly
  while lookup reports an unknown Agent. The reservation timestamp is retained,
  the run stays `uncertain`, the todo stays `waiting_user`, and launches remain
  zero. Direct reservation and launch replay cannot resend the attempt.

Red before the fix: the never-attempted regression failed with expected status
`running`, received `uncertain` after restored authorization and SQLite reopen.
Green after the fix: both new regressions passed.

## Verification

From `packages/server`:

```bash
../../node_modules/.bin/vitest run src/server/personal-tasks/task-service.test.ts src/server/personal-tasks/task-store.test.ts --config src/server/personal-tasks/vitest.config.ts --maxWorkers=1 --bail=1
```

Result: **30/30 passed**, 19 service tests and 11 store tests. The same focused
files also passed **30/30** with the normal server config (without `--config`).

From workspace root:

```bash
node_modules/.bin/tsc -p packages/server/src/server/personal-tasks/tsconfig.json --noEmit
npm run lint -- packages/server/src/server/personal-tasks/task-runs.ts packages/server/src/server/personal-tasks/task-service.test.ts
npm run format:check:files -- packages/server/src/server/personal-tasks/task-runs.ts packages/server/src/server/personal-tasks/task-service.test.ts
git diff --check
```

Focused TypeScript check and whitespace check passed. Lint is not clean: existing
`no-shadow` findings at the plan item lookup and adapter constructor, plus an
existing `no-nested-ternary` finding in review-control expectations. None are in
the new code. Whole-file formatting also fails on both files; reconstructing the
pre-fix source in memory and checking it through formatter stdin confirms both
baseline files already fail. Only the new test block was formatted, preserving
unrelated code. No full suite, live Agent, or daemon integration is claimed.
