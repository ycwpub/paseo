# Persona Runtime Compatibility And Execution Mesh

## Scope

Worktree: `/private/tmp/paseo-persona-parity-20261212`.
Owned changes are restricted to `packages/server/src/server/extension-compatibility/**`,
`packages/server/src/server/execution-mesh/**`, the corresponding standalone
`packages/protocol/src/{extension-compatibility,execution-mesh}.ts` files and this report.
Shared bootstrap, protocol registry and other workers' changes are not owned or
modified by this task. No commits, installation, deployment or daemon restart.

This is a tested compatibility runtime, not complete Persona product parity.
The table and residual limits below are normative, including the E38 integration gap.

## Actual Source Baseline

Reference snapshot: `/Users/bytedance/paseo/persona`, not a claim about current upstream.
Sources used directly:

- `sdk/ts/src/index.ts`, `sdk/go/`: protocol 1 initialization, string IDs,
  namespaced handlers, reverse calls, `rpc.cancel` and templates.
- `sdk/go/wire/schema/{manifest,view,protocol,offload,cloud,code_intelligence}.schema.json`:
  source manifest/contribution types and complete UI15 component union. Referenced
  schemas are recursively projected by `generate-persona-schema.mjs`.
- `sdk/go/wire/viewcheck15.go`: directed graph steps and table cell styles.
- `web/src/lib/view-expr.ts`: source-derived pure expression/model evaluator.
  Only imports/types, formatting and source-specific lint annotations are adapted.
- `server/internal/extension/{points,ui,plan,tools,toolinstall,source_runtime}.go`,
  `server/internal/extmgr/{extension_scopes,extension_sandbox}.go`:
  contribution versions, original package roots, tool/dependency plans, preparation
  lifecycle, run-bound authority and OS sandbox.
- `server/internal/extension/{market_keys,market_oci}.go`: signatures,
  digest-addressed acquisition and retained packages.
- `integrations/dsh/lib/{plugin,map}.js`: `persistence.read()` header/events,
  native event sequence IDs, user-source and append-only tool-result projection.
- `integrations/cursor-cli/{store,companion}.mjs`: native chat metadata/store
  existence, JSONL agent transcripts and labelled terminal ownership.
- `integrations/antigravity/{src/remote-agent.ts,lib/history.js}`: remote
  flag probing, isolated configuration and session namespace.
- `server/internal/devices/{paths_choose,resume}.go`,
  `server/internal/hub/mesh_group.go`: primary-loss election, pinned paths,
  logical peer resume window and forwarding.
- `server/internal/extmgr/extension_nodes.go`,
  `server/internal/modules/execution-pools/resolve.go`: fenced package identity,
  reservations, placement and replacement.
- `server/internal/passwordpake/pake.go`,
  `server/internal/hub/password_login.go`, `server/go.mod`: Persona's
  OPAQUE context, client/server identities, ClientMAC/KE3 verification and
  `github.com/bytemare/opaque v0.18.0`.
- `server/internal/subscriptions/{push,runner}.go`: dedupe, durable collection
  and notification outcome separation.

MIT attribution is retained in both owned modules' `NOTICE.md`.
No bundled Persona binary, branding or PAKE WebAssembly is copied.

## Gap Coverage

| IDs         | Implemented Runtime                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Explicit Boundary                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01-E02     | Original Persona manifest importer preserving typed metadata; Go and TS process SDKs/templates; initialization identity, negotiated typed contribution arrays, reverse calls, deadlines and cancellation                                                                                                                                                                                                                                                                   | Process stdio only; Deno, HTTP/socket/source runtimes rejected. SDKs are scoped adapters, not a redistribution of every original SDK API                                                                                                                                                                                                                                              |
| E03         | Pure Zod wire validators with no transforms; complete source UI15 typed component host map; expression bindings, visibility, serialized local model actions, graph-step/table-style validation                                                                                                                                                                                                                                                                             | Native component implementations, forms/navigation and client registration are parent-owned. Executable HTML is rejected, not rendered                                                                                                                                                                                                                                                |
| E04-E05     | Per-run principal/contribution grants, descriptor-pinned file operations, approved HTTPS broker, hashed audit, revoke and fail-closed sandbox                                                                                                                                                                                                                                                                                                                              | Real macOS sandbox exercised; Linux bwrap/user namespaces and Windows acceptance not exercised                                                                                                                                                                                                                                                                                        |
| E06-E08     | Original tar/tgz/zip archives and bounded legacy bundle; root stripping, source manifest identity, exact bytes/digests/modes, signature trust, retained rollback; signed dependency-closure preview/atomic activation; topological Persona package/tool plans and exactly-once preparation disposal                                                                                                                                                                        | Reject links, traversal, duplicate members, undeclared ZIP sizes and oversized expansion. Tool acquisition/installation and scripts are NOT executed; lifecycle preparations require owner-supplied callbacks                                                                                                                                                                         |
| E23-E24     | Existing scoped MV3 capture, pairing/site grants, durable drafts and uncertain delivery receipts                                                                                                                                                                                                                                                                                                                                                                           | Parent HTTPS routes/approval UX and real installed browser acceptance remain outside this task                                                                                                                                                                                                                                                                                        |
| E25-E29/E32 | Resident ACP bridge plus `createResidentRuntimeAdapter` over a parent-owned `ResidentRuntimeTransport` (listSessions/history/send/cancel) with `projectResidentHistory`; actual Dsh persistence event projection; Cursor native CLI metadata/store plus committed JSONL reads; bounded native file snapshots; Antigravity remote flag probe, isolated namespace/config and `antigravitySessionBinding` session identity; terminal label/PID/creation/idle ownership checks | Live engines and herdr/Orca/Tern adapters are not installed. Cursor `store.db` is existence-checked, not decoded: Persona reads transcripts rather than decoding this store. The resident socket listener/`persona-runtime.v1` upgrade and the Antigravity remote engine are parent/external bindings, not faked here. No fictional common history format replaces the native readers |
| E35-E36     | `MeshContinuation` suspended/resuming/reconnecting/connected/closed machine, bounded dial/resume/reset, pinned peer/session/cursor checks, late socket ownership, pending forward identity, primary-loss election in one SQLite transaction                                                                                                                                                                                                                                | Parent supplies authenticated dialing, transport and authoritative reset. Fresh reset retires old effects as unknown; it never replays them. This is not distributed consensus or a tunnel implementation                                                                                                                                                                             |
| E37         | Fenced active/stopping/absent/unknown package operations, stale retained version/digest or expired-lease detection, actual stop-and-inspect adapter before replacement; `createPackageNodeCoordinator({ database, mesh, ports })` production factory plus `PackageNodePorts` (resolve/install/stop) and `list(nodeId, principal)` ledger enumeration                                                                                                                       | Parent must implement downstream fence-aware stop/inspect/install; an uncertain stop blocks replacement. Real child termination exercised, not fleet deployment                                                                                                                                                                                                                       |
| E38-E39     | One-use, expiring, revision-bound SQLite PAKE admission broker; pinned vetted-library port and Go reference matching Persona's OPAQUE context/identities; existing browser proof/revocation                                                                                                                                                                                                                                                                                | **OPAQUE reference not built or executed**: pinned library unavailable locally; no crypto interoperability evidence or production password-login claim. Broker tests use a fake port. Browser JS cannot pin TLS certificates                                                                                                                                                          |
| E40         | Transactional upgrade admission rejects draining/installing/unknown nodes, pending package operations and live leases before any second install; health rollback and uncertainty handling; observed version/digest/node/pin/platform checks                                                                                                                                                                                                                                | Installer, config preservation and health inspection are parent operations. No actual installation/restart                                                                                                                                                                                                                                                                            |
| E41-E42     | Source-typed secret/cloud/offload/code-intelligence/shortcut/UI payloads; forward and reverse capability validation; widget family and shortcut kind validation; scoped host callbacks; `HostMethodRegistry` + `HOST_METHOD_WHITELIST` + `createPersonaHostMethods(ports)` routing typed capabilities to injected host services, and `ExtensionMarket.listInstalled/retainedVersions/listCatalog` enumeration                                                              | These contracts are not installed providers, native widgets/Shortcuts, entitlements or streaming voice endpoints. The shared `runtime.ts` still constructs the service with an empty host-method registry and no enumeration RPC; that wiring is parent-owned                                                                                                                         |
| D05/D16     | Atomic reservations, quotas/sticky placement/fencing; bounded subscriptions, dedupe/cursor transactions and independent notification retry                                                                                                                                                                                                                                                                                                                                 | Parent management authorization, real collectors, schedules and retention remain required                                                                                                                                                                                                                                                                                             |

## Parent Integration APIs

Public imports: `extension-compatibility/index.ts` and `execution-mesh/index.ts`.
Protocol schemas/types remain standalone and pure Zod; no shared registry is edited.

1. Register `ExtensionSchemaModule`, `BrowserSchemaModule` and
   `ExecutionMeshSchemaModule` with the existing `DaemonDatabase`. Run each
   service's uncertainty recovery once under exclusive startup ownership.
   These new modules do not migrate Persona's original PostgreSQL tables.
2. Import `importPersonaManifest(input,platform,resolved)` to obtain both source
   metadata and the normalized authority manifest. Preserve `original`; manifest
   permissions never auto-grant host authority. Choose reviewed executable/script
   paths, not an arbitrary caller-provided command.
3. Use `servePersonaProgram` and its typed program/context interfaces for TS
   process programs. Go templates live in `extension-compatibility/sdk/go`.
   Forward host calls through the scoped broker; do not give child processes a
   shared daemon token.
4. Instantiate `ExtensionCompatibilityService` with authorized host methods built
   by `createPersonaHostMethods(ports)` (secrets/cloud/offload/codeIntelligence/
   shortcut). `HostMethodRegistry.register` enforces the `HOST_METHOD_WHITELIST`
   and rejects duplicates; only Persona-typed capability methods may be installed.
   `start` accepts `persona`, `config` and a `prepare` callback returning an
   awaited `dispose`. Use `call/stop/close`; contribution negotiation and
   authority are checked on both forward and reverse calls. For known Persona
   capability schemas, reverse parameters receive the authorized contribution ID,
   and both payload and result are validated. The shared `runtime.ts` currently
   constructs the service empty; the parent must pass this registry in.
5. Supply exhaustive `PersonaComponentHosts<T>` and a section renderer to
   `renderPersonaView`. Its `snapshot/action/model` APIs handle bindings and
   local actions; parent dispatch handles remote actions, forms and navigation.
   Use `personaWidget`, `validatePersonaShortcut` and `callPersonaCapability`
   for widget requests, values and typed adapters. Never execute extension HTML.
6. Use `planPersonaInstallation` for source-manifest dependency/tool planning.
   It does not authorize installation. `ExtensionMarket.previewPlan` verifies
   the signed normalized catalog and acquires each digest-pinned source;
   `commitPlan` rechecks trust, expiry, revision, sources and projected
   dependencies, prepares retained versions and activates the whole closure in
   one SQLite transaction. Use `preview/commit` for a single package, and
   explicit `rollback` for verified retained data-preserving rollback.
   Failed preparation may leave verified inactive files, never partial activation.
   Parent must declare direct `fflate` and `tar-stream` dependencies before
   integration; package metadata was not edited by this task.
7. Inject actual ACP/native inspect/history/control connections into
   `RuntimeBridge` and `LeaseRuntimeCoordinator`. Use `projectDshHistory` for
   live `persistence.read()`, `readDshHistory` for exported native snapshots,
   and `readCursorHistory` for native metadata/transcript paths. Use
   `createCursorTerminalAdapter` only with real list/get/idle-send ownership
   evidence. `probeAntigravityRemote` returns supported/unsupported/unverified;
   `antigravityRemoteInstance` keeps local/remote IDs and config roots separate;
   `antigravitySessionBinding` binds a `agyr-`-prefixed remote session without
   impersonating a local `agy` engine. For resident nodes, `createResidentRuntimeAdapter`
   wraps a parent-owned `ResidentRuntimeTransport` (listSessions/history/send/cancel)
   into an inspectable/writable adapter, and `projectResidentHistory` normalizes its
   item stream. Registration never implies unsupported takeover or control capabilities.
8. Connect `MeshContinuationPort.open/reset` to existing authenticated
   transports. Validate the actual peer/pin during dialing. Supply
   `choosePath`, `authorizeForward` and `primaryLost`; bind the last to
   `ExecutionMesh.electAfterPrimaryLoss`. Call `lost(cursor)/recover` under
   the logical peer owner. Reset must authoritatively retire pending effects;
   forward results from a retired session are unknown. Loop/term/principal
   authorization remains required before and after forwarding.
9. Instantiate `PackageNodeCoordinator` through `createPackageNodeCoordinator({
database, mesh, ports })` with `PackageNodePorts` (`resolve`/`install`/`stop`),
   or directly with a verified retained-package resolver. Use `stopStale(principal,
stopAndInspect)` or explicit `stop`: the adapter receives version/digest/lease/fence
   identity and must return matching authoritative absence before `activate`
   replacement. `list(nodeId, principal)` enumerates the retained ledger for the
   deploy/upgrade UI. Do not merely flip a database flag. Use `upgradeVerified`
   with real install, inspect, rollback and verified previous-digest operations.
   Admission shares the SQLite transaction with the draining/upgrade ledger.
10. `PasswordPakeBroker` is admission only. Bind `OpaqueLibraryPort` to the
    pinned vetted implementation, provision owner-managed registration records
    and keys, and enforce TLS/pin verification in the native transport.
    `execution-mesh/references/passwordpake` is an unexecuted Go integration
    reference, not a runnable/login-approved service. Credential rotation is
    checked before and after proof verification; consumed flows never retry.
11. Existing parent HTTPS browser routes must enforce authenticated ownership,
    explicit site approval, destination authorization, origin/CSRF checks,
    body limits and rate limiting. Never expose raw management methods as
    unauthenticated RPC. Preserve all NOTICE files when redistributing.

## Verification

From this worktree's `packages/server`:

```sh
../../node_modules/.bin/vitest run src/server/extension-compatibility src/server/execution-mesh --maxWorkers=1
../../node_modules/.bin/tsc -p src/server/extension-compatibility/tsconfig.json
../../node_modules/.bin/tsc -p src/server/execution-mesh/tsconfig.json
```

From the worktree root, run `oxlint` and `oxfmt --check` on the two owned server
directories and two protocol files. Run `gofmt -l` on the Go SDK/reference.
From `extension-compatibility/sdk/go`:

```sh
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off go test -race -count=1 -v ./...
```

Latest focused suite: **128 tests / 35 files** across `connector-runtime`,
`execution-mesh` and `extension-compatibility`. Both scoped type checks, lint and
format checks pass; Go SDK has **3 passing race-checked tests**.
The OPAQUE reference is deliberately excluded from that Go verification claim.

Real evidence includes:

- Actual restricted TS and compiled Go template processes, plus the actual
  Persona TS SDK bundled from its source; string-ID framing and identity tested.
- Real Python/Node sandbox processes; denied direct files/sockets, reverse
  contribution-granted file calls, revoke during host work and awaited shutdown.
- Real-process reverse capability invalid-parameter/invalid-result tests;
  invalid payloads never invoke the host method. The missing validation failed
  before the fix and passes after it.
- Temporary original zip/tgz/tar files and signed catalogs, actual pinned Git
  repository, OCI layer/manifest digest tests, retained-byte tamper rejection.
  Concurrent closure commits admit one activation; bad second source and expiry
  during preparation leave both active rows and event rows empty.
- Temporary physical SQLite, independent connections and real competing
  processes; one-capacity admission, one-use PAKE receipts and primary-loss
  election term idempotence. PAKE math is a test double, not crypto evidence.
- Real socket reconnection/resume and forwarding; refusal/reset failure,
  cleanup failure, overlapping recovery and old pending-result retirement.
  Expired resume windows require a fresh reset session; invalid resume cursors
  never fall back to reset. The reused-session test failed before the fix.
- Native Dsh events and committed Cursor JSONL fixtures, fake executables for
  real Antigravity help probes, terminal ownership changes and remote/local
  namespace isolation. These are not live-engine acceptance tests.
- A resident transport adapter (listSessions/history/send/cancel) and an
  Antigravity session-binding check; a production package-node factory plus
  ledger enumeration; a host-method whitelist and typed capability routing;
  installed/retained catalog enumeration with an invalid-signature rejection.
- Actual child termination for outdated package stop, expired-lease replacement,
  concurrent draining upgrade rejection across independent SQLite connections.
- UI15 Zod-to-JSON-Schema conversion without transforms, source graph/table
  validation, model/visibility/local actions, scoped widget/shortcut checks;
  existing JSDOM and MV3 Chrome-API test doubles, not installed native UI/browser.

Generated schemas have narrowly bounded generated-section lint exceptions.
The source-derived evaluator preserves its branch structure and sparse-array
semantics with named source-specific exceptions. Runtime logic remains linted.
No full-repository build is claimed; shared modifications belong to other work.

## Operational Limits

Process frames cap at 1 MiB, pending forward calls at 64, reverse calls at 32,
and deadlines at 30 seconds. UI validation caps views at 128 KiB, components at
256, top-level sections at 64 and pages at 8; nested pages and executable HTML
are rejected. Source schema types are not permission grants.

Archives cap at 256 entries/8 MiB expanded bytes, deny links and duplicate/root
escapes, and preserve signed original artifact bytes separately from package data.
Catalogs cap at 1 MiB; tool/package plans never run scripts. Native history reads
are descriptor-pinned bounded snapshots with identity checks, not writes to
native stores. Parent-owned installation roots and runtime-library paths must
not expose unrelated secrets or permit hostile concurrent ancestor replacement.

Mesh/upgrade/package effects cannot be atomically undone after remote dispatch.
Expired fences or deadlines therefore yield unknown outcomes, not success.
PAKE flow state is sensitive owner-local SQLite data and is cleared on consume
or expiry; credentials/records are provisioned outside this broker.
Parent-owned ledger retention is still required at capacity.
Browser tokens/drafts are not encrypted by this module.
No live fleet, provider, password-login or native-device acceptance is claimed.
