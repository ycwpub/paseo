# Native Parent Transfer Verification

Worktree: `/private/tmp/paseo-agent-dock-migration-20261212`.
Implements Exact Root Request 1 from the companion `VERIFICATION.md`.
No commit, installation, shared daemon restart, channel/bootstrap/plugin-host/app edit.
Other contributors' changes remain untouched.

## Contract

- Public `agent.setParent(string | AgentAddress | null, { expectedParent })`.
- `agentParentTransfer` is advertised by the host and required by the SDK.
- Native address labels, not plugin metadata, carry the relationship.
- The durable record mutation checks the expected address inside the per-record
  write queue. A failed atomic write does not modify live labels.
- Rejects missing/archived agents, cross-host/workspace relations, self/cyclic
  edges, stale guards, and transfers escaping an archived current ancestor.
- Graph mutations and archive marking are serialized. The graph lock is released
  before archive enters child lifecycle lanes, preventing cascade deadlock.
- Live labels update on durable commit before later queued snapshots run.
  IDs, provider sessions, turns, permissions, queues and history are not rebuilt.
- `agent.archive({ requireNoChildren: true })` guards predecessor retirement
  against remaining stored/live children. Native CAS, legacy parent-label writes
  and registration cannot attach a child after guarded archive marking wins.
- Existing unguarded archive behavior and no-options SDK call arity are retained.

## Companion Port

- Only handoff integration and its tests changed, plus `native-transfer.ts` and
  `native-transfer.test.ts`. No other companion domain implementation changed.
- Carried task/chat agents with predecessor native parents transfer to successor.
  Independently adopted agents without a native edge remain independent.
- Each verified transfer is recorded durably before guarded retirement.
- Same-directory successors are created through the predecessor's workspace SDK
  handle, avoiding a new workspace that would make native transfer unsupported.
- Partial failure retains committed ownership and briefing. Recovery retries an
  already-transferred child with successor as its expected parent; it does not
  recreate agents or resend enqueued briefing. Unexpected ownership is not overwritten.
- A narrow handoff assertion in `service.test.ts` now expects the native archive guard.

## Passing Verification

- 76 tests across native parent unit/E2E, lifecycle-command and companion suites.
  Native manager coverage: 19 tests; real SDK-to-daemon wire coverage: 2 tests.
- 4 focused public SDK tests for native CAS, detach, errors, capability and retirement.
- Native tests inject real filesystem failures, restart storage readers, exercise
  overlapping archive/transfer orderings, archived ancestors, late attachment,
  and snapshots queued while durable transfer is in flight.
- Wire test uses a real isolated daemon/socket and deterministic provider sessions.
  It verifies broadcast, non-empty history, permission/queue preservation during
  an active turn, stopped-state preservation after cancellation, and guarded archive.
- The second wire test executes actual companion handoff against the isolated
  daemon, verifying same-workspace succession, native child transfer, preserved
  runtime/history, durable transfer steps and predecessor retirement.
- `npm run build:server`, including protocol/client/plugin/server/CLI dependencies.
- Protocol, client and server workspace typechecks; companion owned tsconfig.
- TypeScript Compiler API checks server production roots plus both new native test
  files explicitly, without altering exclusions or suppressing diagnostics.
- Scoped strict lint: 0 warnings/errors. Scoped formatting checks pass.

## Broader Regression Failures

Broader suites were attempted but are not claimed green. These existing assertions
are outside the native transfer implementation and were not rewritten:

- `agent-manager.test.ts:656`: injected timeline store records no writes.
- `agent-manager.test.ts:4612`: archive assertion expects `idle`, receives `closed`.
- `agent-storage.test.ts:418`: legacy `featureValues` still present on loaded config.
- `client/src/index.test.ts:319`: API-key enumeration omits the concurrently added
  `channels` and `shares` properties.

No production provider, external platform action or shared runtime was exercised.
The companion's older verification document describes its pre-port state; this
document records the native capability and handoff port added afterward.
