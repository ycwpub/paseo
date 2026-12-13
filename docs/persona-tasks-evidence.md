# Persona Task Subsystem Evidence

Date: 2026-12-12. Workspace: `/private/tmp/paseo-persona-parity-20261212`.

## Scope

Implemented the task core only: `packages/server/src/server/personal-tasks/**` and
`packages/protocol/src/personal-tasks.ts`. No shared RPC registrations, daemon
changes, dependency installation, or commits. Existing unrelated work is preserved.

Reference behavior: Persona's `server/internal/assistantwire/task_contract.go`,
`task_spawn.go`, and `todo_agent_decisions.go`, plus the existing Paseo migration
design and Task 1 plan. This is a Paseo-native SQLite service, not an import of the
Persona Go runtime.

## Public API

Import server APIs from `personal-tasks/index.js`; protocol schemas and types from
`@getpaseo/protocol/personal-tasks`.

`PersonalTaskService({ store, execution?, authorize? })` exposes:

| Area             | Methods                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| Standalone todos | `createTodo`, `updateTodo`, `completeTodo`, `reopenTodo`, `getTodo`, `listTodos`, `transitionTodo` |
| Owner-scoped DAG | `setDependencies`                                                                                  |
| Timing           | `claimDeadlines`, `claimReminders`                                                                 |
| Plans            | `createPlan`, `editPlan`, `publishPlan`, `getPlan`, `listPlans`                                    |
| Execution        | async `launch`, `launchPlan`, `recover`; `getRun`, `listRuns`, `recordResult`                      |
| Decisions        | `review`, `rework`, `park`, `takeover`, `cancel`, `listReviews`                                    |
| Audit            | `listEvents({ ownerId, afterSequence?, limit? })`                                                  |

`PersonalTaskStore` exposes the same synchronous persistence operations, plus
`claimRun`, `findRun`, `reserveDispatch`, `reconcileRun`, and `control` for the
service's orchestration. These internal execution mutations must not be exposed
directly to untrusted RPC clients. `personalTaskSchema` is an append-only
`SchemaModule`, to be included by the integrating database owner.

Mutations carry `{ ownerId, todoId, expectedRevision }`; edits add `patch`.
Plan edits/publication carry `{ ownerId, planId, expectedRevision }`.
`launch` adds `idempotencyKey`. `launchPlan` requires an explicit published
`version` and returns ordered `{ todoId, run? , error? }` results, one per item.
Plan-item keys are deterministic SHA-256 identities over plan ID, version, caller
key, and todo ID. Failed/blocked/stale items do not cancel independent launches.

`recordResult` takes `{ ownerId, runId, agentId, expectedRevision, outcome,
summary, evidence }`; its CAS is against the **run** revision.
`review` takes `{ ownerId, todoId, runId, expectedRevision, decision, acceptance?,
reason? }`; its CAS is against the **todo** revision. Acceptance criteria contain
`{ criterion, passed, evidenceIds }`, referencing evidence persisted on that run.
Non-acceptance decisions and direct controls require a reason.

Errors are `PersonalTaskError` with `code`, `entityId`, `expectedRevision?`, and
`actualRevision?`. Codes include `NOT_FOUND`, `FORBIDDEN`, `INVALID_INPUT`,
`REVISION_CONFLICT`, `INVALID_STATE`, `DEPENDENCY_CYCLE`, `DEPENDENCY_BLOCKED`,
`IDEMPOTENCY_CONFLICT`, `EVIDENCE_REQUIRED`, and `STALE_RUN`. Plan item errors are
plain serializable objects; unexpected adapter errors use `EXECUTION_ERROR`.

## Behavioral Guarantees

- Standalone todos need no Agent, inbox source, project, or adapter. Manual
  completion is separate from evidence-reviewed execution completion. Executed
  todos cannot bypass review by using `completeTodo`.
- `after` blocks until the predecessor is manually completed or accepted by
  review. `part_of` is a hierarchy edge, not a completion blocker. Both edge kinds
  participate in cycle detection. Replacement, owner checks, CAS, and audit
  events share one `BEGIN IMMEDIATE` transaction. Completing/reopening a
  predecessor releases/revokes dependent readiness.
- Published plan versions are immutable snapshots of item IDs and expected todo
  revisions. Editing creates a new draft version; publication validates every
  item. A changed item requires a new published plan, not mutation of history.
- Run ID, Agent ID, todo snapshot, launch key, and todo ownership are committed
  before adapter launch. The dispatch reservation is also committed before the
  external call. SQLite uniqueness and reservation prevent repeated launches
  across service reconstruction and competing callers.
- Recovery may dispatch a claim that has **never reserved an attempt**. Any
  reserved attempt, including a crash before the external call or a lost
  acknowledgement, is only looked up by its persisted Agent ID. An unknown Agent
  becomes `uncertain` / `waiting_user`; it is never silently recreated.
- Successful execution moves to `review`, not `completed`. Acceptance requires
  the latest successful run, current todo CAS, nonempty persisted evidence,
  distinct passing criteria with valid evidence references, and completed
  predecessors. Rework records an immutable review and permits a new explicit
  attempt with a new key. Old callbacks and old reviews are fenced.
- Park/takeover/cancel retire run authority and record events. Late launch
  acknowledgements and result callbacks cannot restore the retired run.
- Deadline/reminder claims are once per todo, kind, and absolute millisecond
  instant, including timezone-equivalent edits, process reconstruction, and
  remove/re-add. Rescheduling to a genuinely new instant creates a new eligible
  claim. Completed/canceled todos do not emit timing claims.

## Integration Boundaries

- The service is server-side. RPC must derive `ownerId` from the authenticated
  session, authorize reads/decisions, and provide the `authorize` callback for
  session-specific execution rights. An injected adapter without a callback is
  treated as an already-authorized trusted server capability; no adapter means
  execution is denied. Denied launches do not claim a run or call the adapter.
- `PersonalTaskExecutionAdapter.launch({ run, todo })` must create/use exactly
  `run.agentId`. `lookup({ run })` returns `unknown`, `running`, or a final
  `succeeded`/`failed` result with summary and evidence. No live daemon adapter
  is registered in this change.
- Direct controls persist ownership cancellation/fencing; they do not terminate
  an external OS process. The integrating adapter/controller must stop the
  existing Agent when appropriate. Rework deliberately authorizes a new attempt;
  it is not automatic retry of an uncertain attempt.
- Evidence is validated structurally and bound to a persisted result, not fetched
  or independently verified by this subsystem. Only a trusted reviewer may
  assert acceptance. Timing APIs durably claim events, not deliver notifications;
  notification delivery/retry belongs to an integrating consumer.

## Focused Verification

Final results on 2026-12-12:

- Source-alias focused run: **28/28 passed** (11 store tests, 17 service tests).
- Normal server config using the refreshed protocol artifact: **28/28 passed**.
- Focused TypeScript check: **passed**, including tests and the protocol module.
- Single-module protocol artifact build: **passed**.
- Scoped Prettier check: **passed**; `git diff --check`: **passed**.

All tests use real temporary SQLite files through
`openDaemonDatabase({ path, modules: [personalTaskSchema], logger })`. Launch tests
use an actual filesystem-backed adapter with exclusive Agent-file creation, not
mocked SQL. They assert the run exists before adapter launch and reject duplicate
Agent file creation. Tests include reconstruction with database close/reopen,
separate SQLite handles, partial-schema upgrade/backfill, CAS rollback, mixed DAG
cycles, published history, claim-only/reserved crash windows, lost acknowledgement,
independent failure, authorization denial, review gates, and late callback fencing.

From workspace root:

```bash
node_modules/.bin/tsc -p packages/server/src/server/personal-tasks/tsconfig.json --noEmit
```

From `packages/server`:

```bash
../../node_modules/.bin/vitest run src/server/personal-tasks/task-store.test.ts src/server/personal-tasks/task-service.test.ts --config src/server/personal-tasks/vitest.config.ts --maxWorkers=1
```

The task-local Vitest config aliases only the new protocol module to source. The
task-local TypeScript config checks the subsystem, protocol, tests, and their
database dependencies without running a repository-wide check.

Protocol artifact refresh (only this module, no shared code generation):

```bash
node_modules/.bin/tsc packages/protocol/src/personal-tasks.ts --target ES2020 --module NodeNext --moduleResolution NodeNext --skipLibCheck --strict --declaration --declarationMap --sourceMap --outDir packages/protocol/dist
```

Then the same two test files are also run with the normal server Vitest config,
without the source alias, to verify published-module imports. No full suite or
live daemon execution is claimed.
