# Quality P2: Bounded Run Recovery And Reading History

Date: 2026-12-12.
Workspace: `/private/tmp/paseo-persona-parity-20261212`.

## Scope

Production edits are limited to `personal-tasks/task-runs.ts`, `task-store.ts`,
`task-service.ts`, `task-schema.ts`, and `personal-domains/pages.ts`. Corresponding
changes add `task-runs.test.ts`, `personal-domains/pages.test.ts`, and pagination
schemas in `packages/protocol/src/personal-tasks.ts` and `personal-domains.ts`.
This evidence is stored inside the allowed `personal-tasks` directory. Existing
evidence, unrelated changes, shared registries, and generated files are untouched.
No commits, dependency installation, deployment, or daemon operations performed.

## Cause And Fix

Run history previously selected and decoded every owner run, ordered by `rowid`.
Recovery then filtered terminal runs and checked every candidate todo in memory.
`listRecoverableRuns` now selects only owner-matching `claimed`, `running`, and
`uncertain` runs joined to their owner-matching todo's `activeRunId`. Terminal and
inactive history is never decoded. Recovery walks this dedicated query in batches
of 100, preserving full recovery rather than silently truncating at the list cap.
Each batch advances using the last original run ID, even if processing makes that
run terminal. Authorization and durable dispatch reservation remain unchanged.

`listRuns` accepts `afterRunId` and `limit`, returns at most 100 by default, and
clamps positive integer limits to 500. The cursor resolves the run's insertion
position within the requested owner and optional todo. Foreign, missing, and
wrong-todo cursors fail with `INVALID_INPUT`. Existing todo ownership checks remain.
An additive index-only migration supplies owner/insertion-order and partial active
run indexes; existing payloads and insertion order are preserved.

`pages.readings` previously selected the complete page history. It now accepts
`afterReadingId` and `limit` with the same 100 default and 500 cap. Ownership and
scope are checked before cursor lookup, which is restricted to the requested page.
Chronological order remains `(julianday(at), id)`, including equivalent instants
expressed with different offsets. Equal-time IDs and later instants use separate
SQL seeks with limits whose combined result cannot exceed the requested bound.
A tuple predicate alone did not seek the expression key in SQLite's query plan.

`PageService` creates the chronological expression index once via idempotent
initialization in `pages.ts`, avoiding edits to the shared domain schema. Existing
databases incur a one-time index build, not a history sort on each page request.

Both public list APIs retain their array return shape. Continue with the last
returned item's ID; an empty page means exhaustion. Pagination is not a snapshot:
later run appends and readings after the cursor may appear, while backfilled
readings before the cursor do not. Updates to run status do not move its cursor.

## Regression Evidence

Nine new tests use real temporary SQLite files:

- Run list default/max bounds, invalid limits, and complete 511-row traversal in
  73-row pages without gaps or duplicates.
- Owner/todo cursor isolation, equal creation timestamps, status updates, appends,
  exhausted pages, and close/reopen continuation.
- 105 active runs with 510 deliberately malformed terminal payloads, a malformed
  inactive claim, and another owner's active run. Recovery never parses excluded
  history, launches each eligible run once, and subsequently completes all runs
  across batch boundaries without skipping or redispatching them.
- Actual populated pre-index schema upgrade preserves ordering and active runs.
- Reading default/max bounds, invalid limits, and complete 510-row same-instant
  traversal in 73-row pages.
- Reading offset equivalence, ID tie-breaking, backfills, appends, exhausted pages,
  SQLite reopen, and owner/page/scope cursor rejection.
- `EXPLAIN QUERY PLAN` confirms owner run index seeks and partial recovery index
  use with no temporary sort; readings seek both `(instant, id)` keys for ties and
  the instant range for later readings, also without temporary sorting.

Before implementation all six initial regressions failed: lists returned 511/510
rows instead of 100, pagination was missing, and recovery attempted to parse
`not-json` terminal history. The subsequent chronological-index regression failed
with `USE TEMP B-TREE FOR ORDER BY` before index initialization was added.

## Verification

Run from workspace root:

```bash
node node_modules/vitest/vitest.mjs run --config packages/server/src/server/personal-tasks/vitest.config.ts packages/server/src/server/personal-tasks packages/server/src/server/personal-domains --maxWorkers=1
node node_modules/typescript/bin/tsc -p packages/server/src/server/personal-tasks/tsconfig.json --noEmit
node node_modules/typescript/bin/tsc -p packages/server/src/server/personal-domains/tsconfig.json --noEmit
npm run format:check:files -- packages/server/src/server/personal-tasks/task-runs.test.ts packages/server/src/server/personal-domains/pages.test.ts
git diff --check
```

Result: **76 tests passed across seven files**, including nine new regressions.
Both scoped TypeScript checks and new-test formatting passed. `git diff --check`
passed; these persona files are pre-existing untracked files, so that command does
not validate their contents. Production files were not reformatted wholesale.

Lint on all nine changed TypeScript files reported zero warnings and one existing
`no-shadow` error at `task-runs.ts:229`, the unchanged plan-item lookup
`const item = plan.items.find((item) => item.todoId === todo.id)`. No new lint
findings were reported. This pre-existing issue is also recorded in
`recovery-p2-evidence.md` and is outside this fix's behavior changes.

Temporary databases are removed by test cleanup. No whole-repository suite or live
Agent/daemon integration is claimed.
