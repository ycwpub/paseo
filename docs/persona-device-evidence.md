# Device Tools Evidence

## Approved Scope And Plan

Device-tools core only, completed in `/private/tmp/paseo-persona-parity-20261212`
on 2026-12-12. Edits restricted to `packages/server/src/server/device-tools/**`,
`packages/protocol/src/device-tools.ts` and this document. No shared RPC bootstrap,
registry, routes, package exports, dependency installation, commits, merges,
installation, publication or daemon restarts. Native adapters are a subsequent task.

- [x] Inspect Persona phone-tools documentation, Swift registry/confirmations,
      ToolResultOutbox, Go primary selection/write queue and Paseo SQLite/Expo APIs.
- [x] Run the partial baseline (17 passing), then failing safety regressions.
- [x] Implement `packages/protocol/src/device-tools.ts`: closed tool catalog,
      strict argument/envelope schemas, registration, confirmation, claim and receipt.
- [x] Implement `packages/server/src/server/device-tools/`: append-only schema,
      durable store and authority-controlled synchronous service with injected clock.
- [x] Test cross-owner/scope access, revocation, offline/deadline, serial concurrency,
      duplicates, ambiguous writes and physical database reopen.
- [x] Add a strict parent dispatch bridge and an independent durable result outbox.
- [x] Run scoped types, tests and lint; document parent wiring/platform gaps below.
- [ ] Subsequent task: native adapters, local execution journal, foreground/OS gates,
      client UI, transport registration and real-device acceptance.

Architecture: transport supplies an opaque authenticated principal, never a client
owner ID. Injected authority resolves owner/device and separately validates the
original Agent permission at enqueue, confirmation and claim. SQLite transactions
serialize confirmations and execution claims; unknown writes block later writes
on that device until a matching receipt reconciles them. Registration revisions,
request revisions, deadlines and random confirmation/claim IDs fence stale dispatch.
The device supplies stable result IDs, preferably UUIDs. The core does not execute
native mutations or guarantee exactly-once native effects.

## Public Integration API

Import the source-level `packages/server/src/server/device-tools/index.ts`
using a `.js` import specifier. This is intentionally not a package export or an
already registered RPC. It exports:

- `deviceToolsSchema`: server requests, devices, receipts and additive v2
  connection fencing/advertised-capability migration. Include in the parent's
  `openDaemonDatabase` module list before constructing the service.
- `DeviceToolsService({ database, authority, clock })`: synchronous domain API.
  `clock` returns epoch milliseconds. Call `recoverOnStartup()` exactly once,
  before accepting connections, then periodically call `sweep()`. Never call
  startup recovery on a second live service sharing the database.
- `DeviceToolsDispatchBridge(service).dispatch(principal, input)`: strict action
  allowlist returning `{ action, data }`. Validation/authorization errors throw;
  parent transport maps them to its existing error response. It never derives
  identity from message payloads or calls a native executor.
- `bridge.disconnect(principal)`: trusted transport-close hook, not an RPC action.
  Principals must be opaque, session-specific authenticated tokens. Supply one
  service/bridge per daemon for consistent online routing. Database fencing stops
  an older service/session from claiming after a new session takes ownership;
  online discovery is not a distributed presence service.
- `DeviceToolResultOutbox({ database, authority })` and
  `deviceToolResultOutboxSchema`: independent result spool, installable in a
  separate SQLite database without server device/request tables.
  `stage(principal, receipt)` persists immutable results before sending;
  `pending(principal)` lists unacknowledged receipts in sequence order;
  `acknowledge(principal, ack)` marks only the exact tuple, returns `true` once
  and `false` on repetition. Retained ACK tombstones prevent re-staging/re-sending
  an already acknowledged result. No outbox method claims or executes work.

Dispatch actions and required authority scopes:

| Scope                            | Actions                                                               |
| -------------------------------- | --------------------------------------------------------------------- |
| `device-tools:manage` (account)  | `devices`, `set_primary`, `set_capabilities`, `revoke`                |
| `device-tools:request` (account) | `enqueue`, `get`, `revise`, `cancel`                                  |
| `device-tools:execute` (device)  | `register`, `connect`, `get`, `next_confirmation`, `confirm`, `claim` |
| `device-tools:result` (device)   | `receipt`, `reconcile`, all result-outbox methods                     |

`DeviceToolsAuthority` requires `resolve(principal)`, `allowsScope({ principal,
ownerId, deviceId?, scope })`, and `allowsAgent({ ownerId, agentId, permissionId,
tool })`. The parent must resolve the actual Agent owner and original permission
scope for the specific tool, including sensitive health scopes, rather than trust
the client-supplied Agent/permission IDs. Device confirmation is an additional
gate, not a replacement for original Agent authorization.

Payload shapes are exported as `DeviceToolsDispatchSchema` and
`DeviceToolsDispatch` from the protocol file. Actions use `registration`, `request`,
`confirmation`, `receipt`, or `change` envelopes as appropriate. `get`/`cancel`
take `requestId`; `set_primary` takes a nullable `deviceId`; `revoke` takes
`deviceId`. `set_capabilities.change` requires `{ deviceId, revision,
capabilities }`. No lifecycle/timer or arbitrary method names are dispatchable.
`next_confirmation` returns only the ID/revision/token; fetch the same request
using `get` for the exact call/arguments to display. `receipt` returns
`{ request, ack }` only after its transaction commits. ACK fields bind `ownerId`,
`deviceId`, `resultId`, `requestId`, `revision`, and `claimId`. Pass only ACKs from
the authenticated server to the outbox; the schema is not a signature.

## Safety And Recovery

- Registration defaults to no capabilities. Initial explicitly declared
  capabilities represent device-local opt-in. Re-registration intersects them
  with the prior enabled set, so it cannot re-enable an owner's disabled tools.
  Owner toggles use revision checks and cannot enable an unadvertised tool.
  Any registration/capability revision invalidates undispatched work; dispatched
  writes become `unknown`. Revocation clears primary and fences the connection.
  Re-pairing a revoked device requires a new device ID.
- Selection considers only the authenticated owner's non-revoked opted-in
  devices. Writes pin to an eligible primary, including when offline; without
  `queueIfOffline: true`, offline targets fail. Reads may use an online fallback
  and cannot queue offline. Explicit targets and already queued work never move
  when the primary changes. Without a primary, an online eligible device wins;
  offline queue fallback is deterministic (registration time, then ID).
- Per-device write FIFO includes pending, confirmed, executing and unknown work.
  Only the head write can display/accept confirmation or claim execution; reads
  can bypass writes. SQLite transactions serialize claims. A claim is issued
  once; it is not an execution retry or a guarantee of native success.
- Deadlines are checked by sweep and inside confirmation/claim transactions.
  Expired undispatched work is `expired`; effects of dispatched writes remain
  `unknown`. Disconnect, restart, replaced connection and observed device-auth
  loss invalidate displayed/accepted confirmations; durable work stays pending
  and requires fresh confirmation after reconnect. Original Agent revocation
  fails unclaimed work and makes dispatched writes unknown.
- Cancel/revise cannot replay unknown/executing writes. Unknown writes block
  later writes until a matching receipt proves success or definitive failure.
  Reconciliation lists only the authenticated device's unknown requests and
  never executes them. Bound late receipts remain acceptable after deadline,
  cancel or device revocation if the sender still has result-reporting scope.
- Receipts are immutable by result ID. A distinct final receipt may reconcile an
  earlier unknown receipt for the same claim; one final outcome per claim is
  enforced. Repeated receipts/ACKs, mismatched claims and stale confirmations
  cannot create a new execution claim. Lost ACK recovery retries the receipt,
  never the native mutation. Outbox and server persistence are separate commits.

## Verified Evidence

39 targeted tests pass: 29 real temporary-SQLite core tests, 5 separate
server/device-SQLite bridge/outbox tests, and 5 pure protocol tests. Core tests
physically close/reopen databases and upgrade a real v1 schema. Coverage includes
owner/scope rejection, primary/offline selection, serial claims, deadline crossings
between sweep and transaction, revision/cancellation/revocation, connection
replacement, unknown-result reconciliation, lost ACK, durable ACK tombstones and
stale ACK isolation. Test receipt outputs are synthetic evidence of state-machine
behavior, not evidence of a real clipboard/contact/calendar mutation.

Commands, from the worktree root (existing dependencies only):

```bash
./node_modules/.bin/vitest run packages/server/src/server/device-tools --config packages/server/vitest.config.ts --maxWorkers=1
./node_modules/.bin/vitest run packages/server/src/server/device-tools/protocol.test.ts --config packages/protocol/vitest.config.ts --maxWorkers=1
./node_modules/.bin/tsgo -p packages/server/src/server/device-tools/tsconfig.json --noEmit
./node_modules/.bin/oxlint packages/server/src/server/device-tools packages/protocol/src/device-tools.ts
./node_modules/.bin/oxfmt --check packages/server/src/server/device-tools packages/protocol/src/device-tools.ts docs/persona-device-evidence.md
```

## Platform Limits

No native adapter, client UI, shared RPC route, package export, push transport,
background timer or installed application was changed or exercised. The closed
catalog declares typed requests, not actual platform support. The foreground
helper is advisory; a subsequent adapter must recheck foreground state, current
OS authorization, device/request revisions, deadline and its durable local
execution journal immediately before effects, and never execute the same claim
twice. A crash between a native effect and result persistence is inherently
ambiguous; this core intentionally blocks/reconciles instead of replaying it.

The outbox uses synchronous `DaemonDatabase`/SQLite interfaces and was exercised
with Node SQLite on macOS. It is not an Expo, Swift, Android or HarmonyOS adapter;
native storage bindings and execution journaling still need implementation.
Existing SQLite WAL uses `synchronous=NORMAL`: process restart/reopen retention
was tested, power-loss durability was not. Rows contain tool payloads/results
and ACK tombstones indefinitely; retention and encryption policy remain parent
integration work. Existing database private-file protections apply.

No real-device permissions, foreground/background behavior, HealthKit/Health
Connect, system phone/message/home controls, Accessibility/CGEvent, iPhone or
Android control, watchOS/visionOS/HarmonyOS targets, or platform builds were
verified. Do not advertise these merely because the protocol accepts them.

## Reference Baseline

Local snapshot `/Users/bytedance/paseo/persona`, not fetched or modified:

- `docs/apple/phone-tools.md`: source toggles, foreground restrictions, primary
  routing, serial ID-specific confirmation, offline write ambiguity.
- `apple/Persona/PhoneTools/PhoneToolRegistry.swift`: native source authorization
  and per-call checks; no assumption that transport authentication grants writes.
- `apple/Persona/App/PhoneConfirmations.swift`: one displayed confirmation and
  ID-specific answers which do not apply to the next queued request.
- `apple/Persona/App/ToolResultOutbox.swift`: reconnect result retention. This
  migration uses a durable journal rather than copying its in-memory queue.
- `server/internal/hub/phone_primary.go`, `phone_write_queue.go`: device-specific
  selection and durable delivery; uncertain side effects must not be replayed.

Paseo exposes `openDaemonDatabase` through `database/index.ts` with synchronous
transactions and module-owned migrations. Existing app dependencies include
`expo-clipboard`, `expo-notifications`, `expo-sqlite`, `expo-linking`, and React
Native. Contacts, calendar, location, HealthKit/Health Connect and media-library
libraries are not installed. Unsupported adapters must not advertise support.
