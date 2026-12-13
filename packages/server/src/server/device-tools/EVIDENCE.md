# Device Tools P2 Fix Evidence

Date: 2026-12-12
Worktree: `/private/tmp/paseo-persona-parity-20261212`
Scope: `packages/server/src/server/device-tools/**` only. No shared protocol,
database, transport, configuration or root documentation edits in this task.

## Result Access

- Added `DeviceToolsService.result(principal, requestId)`. Identity and view scope
  come from the trusted authority; account callers are restricted to their owner,
  device callers to the request's assigned device. Original Agent permission is
  checked before exposing an outcome.
- `get` returns a local `DeviceToolRequestView` with nullable `result`. Request and
  result are read in one database snapshot. Existing bridge `get` exposes this
  view without adding an action to the shared protocol. Its strict dispatch
  schema rejects caller-selected owner, result, revision and claim selectors.
- Result lookup binds owner, device, request, revision and claim, matches the
  request's current outcome state, and validates the encoded receipt tuple. A
  stale receipt is not returned. Unknown-to-final reconciliation returns the
  final receipt, even after a delayed duplicate unknown delivery.
- Receipt ingestion now checks the current revision/claim before its duplicate
  branch. Valid retries remain idempotent, including after physical reopen.

## Bounded Sweeps

- Active selection uses `pending/confirmed/executing`, sequence keyset pagination
  and `LIMIT 100`. Each timer/startup batch has a separate write transaction and
  a batch-local device cache. Terminal request JSON is not loaded or decoded.
- Enqueue sweeps its owner; get/cancel/revise sweep owner and request;
  confirmation/claim/reconciliation sweep authenticated owner and device.
  Authentication/scope checks precede those scoped sweeps. Trusted timer sweeps
  still visit all active owners.
- Dispatch and oldest-write selection use `LIMIT 1`, not historical arrays.
  Disconnect and registration invalidation use bounded, device-scoped active
  reads inside their existing atomic transaction. Unknown writes remain
  reconciliation blockers and are not blindly replayed.
- Append-only schema v3 adds partial active sequence/owner/device/write indexes,
  a result tuple index and a connected-device index. Existing tables/data and
  earlier migrations are unchanged.

## Regression Evidence

- The initial result API and bridge regression tests failed before implementation:
  the service result method and bridge result field were absent.
- New stale-duplicate regression command, run before the tuple-validation fix:
  `npx vitest run src/server/device-tools/core.test.ts -t 'retained duplicate receipt' --reporter=verbose`
  in `packages/server`. Both cases failed with
  `expected [Function] to throw an error` (current revision/claim changed).
  Both pass in the final focused run.
- Real SQLite fixture: 5,000 terminal requests have deliberately invalid request
  JSON, plus 253 active requests across two owners. Instrumented selection
  observes batches `[100, 100, 53]`, transactions `[1, 2, 3]`, increasing keyset
  cursors, six cached device reads total and 253 expired requests. All 5,000
  terminal rows remain; no terminal decoding occurs.
- A separate 2,500-row terminal-history fixture covers enqueue/get, confirmation,
  claim, disconnect, reconciliation, registration invalidation and startup after
  physical close/reopen.
- Scope tests leave other requests, devices and owners untouched, and show that
  missing/revoked scopes and wrong-device get do not sweep the target's work.
- Output tests cover null, false, numbers, strings, arrays and nested objects;
  failure/unknown receipts; wrong owner/device/scope/Agent permission; stale
  stored tuple columns; encoded tuple mismatch; and durable output after reopen.
- Populated v2-to-v3 migration preserves 2,502 requests, a connection field and a
  successful native receipt. `EXPLAIN QUERY PLAN` uses the global/owner/device
  active partial indexes and active-write index without a temporary order sort.

## Final Focused Checks

Run in `packages/server`:

```sh
npx vitest run src/server/device-tools --reporter=default
```

Result: 4 files passed, 69 tests passed (46 core, 12 sweep, 6 bridge, 5 protocol).

Run at worktree root:

```sh
npx tsgo -p packages/server/src/server/device-tools/tsconfig.json --noEmit
npm run lint -- packages/server/src/server/device-tools
npm run format:check:files -- packages/server/src/server/device-tools
```

Results: typecheck exit 0; lint 0 errors and 0 warnings; all matched files formatted.

## Limits

Focused synthetic native receipts and real SQLite persistence/migration were
verified. No actual device OS adapter, live network transport or full repository
suite was exercised. Sweeps remain synchronous overall; batching bounds each
transaction and materialized request set, not total duration for a huge active
backlog. No commit, merge, installation or shared daemon restart was performed.
