# Persona Shared Integration

## Latest Runtime Integration (2026-12-12, Authoritative)

Status: latest modules integrated in `/private/tmp/paseo-persona-parity-20261212`. This section supersedes the historical stages below. No commits, installation, shared daemon changes, restart, or live-platform acceptance. App code, shared protocol registries, and the parallel-owned `channel-originals.ts`/`native-admission.ts` were not edited by this integration. The two Persona request/response envelopes are unchanged; `PERSONA_OPERATIONS` is the explicit operation allowlist.

### Implemented Bindings

- `daemon-channels.ts` binds the exported original Lark/WeCom ports through daemon-owned route configuration and the current channel services/stores. Source settings must be empty and connector/account/credential reference/owner/scope must match the trusted route. JSON never supplies tokens or channel transport instances. Connector originals ingestion, provenance, replay, revocation, reply forwarding and reconciliation use the existing ports. `original-permissions.ts` accepts only exact original Agent permission events, snapshots grant inputs, and expires pending grants after five minutes; an RPC approval boolean cannot grant delivery. Actual channel delivery still requires the original approved input and current platform permission.
- Connector RPC exposes `sourceCapabilities`, `discover`, and the explicit `search/archive/history/threads/files/settle/actions` paths. Query aliases can invoke only read operations. Each source reports its actual adapter allowlist; unsupported calls fail rather than pretending success. GitHub notifications/issues/pulls/comments/files/review semantics retain the module's real adapter, configured API-host restriction and original credentials.
- `daemon-machines.ts` supplies configured local and remote iMessage factories. Local reads require the exact daemon-selected database and SQLite binary. Remote reads use the original remote-Mac connector with an absolute, digest-checked trusted command wrapper, bounded execution, base64 JSON argument and current read authority. RPC cannot choose a command, SSH host, binary or unconfigured filesystem path. Remote methods expose only the connector's read/search/archive/history/threads capabilities, not invented send or attachment-byte support.
- Media RPC covers original materials/attachments, typed weekly facts and deterministic digests, call records/outcomes, subscriptions and their receipts. `weekly-effects.ts` supplies actual PersonalTaskStore facts and saved Assistant activity, without loading provider sessions. `configured-media.ts` uses the existing configured Speech provider for integrity-checked mono PCM16LE transcription at the provider's exact sample rate. Existing no-tool summary/minutes inference and opt-in voice artifacts are retained.
- Subscription recipes can call only a daemon allowlist of original connector read operations and three existing Workflow read methods. Workflow results exclude environment and run-input credentials; scripts are not executed. Delivery to Inbox and Knowledge Archive has independent durable receipts. Replay after deleting the host receipt does not duplicate the already-persisted destination item. No external message is implied by local Inbox/KB delivery.
- `calendar-effects.ts` binds review schedule and cancellation to actual `calendar.create`/`calendar.delete` requests in the original device queue. An active daemon-selected Agent must have the exact pending tool input; enrolled-device capability/opt-in and a separate foreground confirmation remain required. Receipts retain the actual event identifier for cancellation and replay. Offline/uncertain outcomes do not fabricate success or retry outside the original queue.
- Experience RPC exposes installed avatar manifests/files, persisted owner-scoped avatar choice with revision checks, cards/submissions/supersession/thread visibility, review events and comments, action operations when an original action authority is supplied, and Assistant shares. Shares derive from saved original Assistant rows, exclude tool events and protected sources, and fail on revision drift, expiry, revocation or lost authority. A short-lived cache is refreshed before reads; no provider session is loaded.
- `info` returns `reviewPortalUrl` and `sharePortalUrl` only from a configured canonical HTTPS origin. Bootstrap mounts the existing review handler and refreshed read-only `/persona-shares/view` handler. Public share reads use the opaque bearer token and no-store responses, not daemon credential impersonation; current original-source authority remains required. No actual public URL was configured or invented in this worktree.
- Extension RPC exposes the Persona importer, UI15 view validation, dependency planning and SDK package preparation. `sdk-package.ts` returns real generated Node SDK files, byte digests and license notices, never installs dependencies or executes supplied code. `sdk-bundle.json` is a retained static build artifact, so production does not require an ambient sibling TypeScript source tree. Existing signed market and sandbox execution remain separately authorized.
- `provider-history.ts` exposes original saved Paseo histories across the existing providers, plus daemon-bound Cursor and DSH native histories. Native file roots and session bindings are never wire-selected. Existing lease-bound local mesh operations and the `MeshContinuation` connection state machine are exposed with revocation/shutdown cleanup. Native transport admission, enrollment, scopes, confirmation and receipt fields from the parallel host work are preserved.
- Optional `passwordpake/` uses the actual pinned `github.com/bytemare/opaque v0.18.0` implementation, not a homegrown cryptographic substitute. The command checks its real Go build dependency metadata; replaced libraries are rejected. Bootstrap validates configured executable digest/no-follow access and the suite/library before exposing `password.start/finish`. Provisioned records and keys stay in trusted daemon configuration. This password proof is not a replacement for daemon authentication and does not mint owner tokens.

### Capability Contract

`capabilities` returns the operation registry plus granular adapter flags: connector kinds, original task/Assistant execution, native binding/history, extension execution/import/SDK/planning, PAKE, mesh continuation, media summary/minutes/transcription/voice/calendar/cancel/confirmed todo, weekly todos/Assistant rhythm, call effects versus persisted call outcomes, materials, subscriptions and the readonly subscription tool names, avatars, actions and shares. Owner-effect flags also require the corresponding live daemon/workspace permissions. Source discovery provides per-adapter method availability. A bound adapter is not a claim of provider health, platform authorization, OS permissions, configured-source reachability or completed effects; those are checked at the operation boundary. Missing configuration is retryable after authorized configuration, not a hardcoded permanent disable.

### Trusted Opt-In Configuration

All of these are daemon-admin inputs, not Persona RPC settings. JSON schemas are strict and invalid configuration fails closed. No credentials were added to the worktree.

| Setting                                 | Exact Contract                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASEO_PERSONA_CHANNEL_ROUTES_JSON`     | Array of `{kind,connectorId,account,credentialRef,actorId,...}`. Lark adds `botId,chatId,chatType` (`group`/`p2p`); WeCom adds `conversationId`. Values must match current original stores. See `DaemonChannelRoutesSchema`.                                                                                                                                                                      |
| `PASEO_PERSONA_IMESSAGE_ROUTES_JSON`    | Array with `connectorId,account,credentialRef`; `kind:remote` adds `machine,executable,sha256,args`, or `kind:local` adds absolute `databasePath,sqliteBinary`. Remote wrapper receives one final base64-encoded `{method,args}` argument and emits original connector JSON. SSH authentication/remote installation remain the configured wrapper's responsibility; never use RPC-supplied shell. |
| `PASEO_PERSONA_SUBSCRIPTION_TOOLS_JSON` | Array of `{name,connectorId,operation}` where operation is `search/archive/history/threads/files`. Current source authorization applies on every read. Existing `workflow.scripts`, `workflow.runs`, `workflow.run` are additional readonly tools.                                                                                                                                                |
| `PASEO_PERSONA_CALENDAR_AGENT_ID`       | Existing active original Agent with the exact pending calendar request. Does not create an Agent or calendar event by itself.                                                                                                                                                                                                                                                                     |
| Existing Speech/provider configuration  | Transcription uses `SpeechService.resolveDictationStt/resolveDictationSttLanguage`; summary/minutes use the already-configured voice LLM provider/model. No new credentials or alternate inference process authority.                                                                                                                                                                             |
| `PASEO_PERSONA_VOICE_ARTIFACTS=1`       | Enables original configured TTS artifacts; not delivered audio.                                                                                                                                                                                                                                                                                                                                   |
| `PASEO_PERSONA_REVIEW_ORIGIN`           | Canonical HTTPS origin, with no credentials, path, query or fragment. It must be a real reachable deployment chosen by the administrator.                                                                                                                                                                                                                                                         |
| `PASEO_PERSONA_AVATAR_ROOTS`            | Additional absolute avatar roots separated by the platform path delimiter; the existing `<paseoHome>/avatars` root is included.                                                                                                                                                                                                                                                                   |
| `PASEO_PERSONA_NATIVE_HISTORY_JSON`     | Array of `{kind:cursor,root,sessionId,chat,transcript}` or `{kind:dsh,root,sessionId,file}`. Absolute trusted root and exact session mapping; reader containment checks apply.                                                                                                                                                                                                                    |
| `PASEO_PERSONA_PAKE_CONFIG_JSON`        | `{executable,sha256,hubId,pin,credentials}`. `credentials` maps credential IDs to `{principal:owner,revision,record,keys}`. Records/keys must be provisioned with the pinned OPAQUE implementation. Optional command requires the Go toolchain selected by its `go.mod` (Go 1.26).                                                                                                                |
| Existing opt-ins retained               | `PASEO_PERSONA_GITHUB_TOKEN`, `PASEO_PERSONA_MAIL_CONFIG_JSON`, `PASEO_PERSONA_SMTP_CONFIG_JSON`, `PASEO_PERSONA_SENT_MAILBOX`, `PASEO_PERSONA_EXTENSION_TRUST_JSON`, `PASEO_PERSONA_LOCAL_MESH_NODE`, `PASEO_PERSONA_HEALTH_GRANT_ID`, `PASEO_PERSONA_HEALTH_MANAGE`, `PASEO_PERSONA_BROWSER_ORIGINS`, `PASEO_PERSONA_CONNECTOR_POLL_MS`. Original host-stage authority restrictions remain.     |

### Verification

Final run: **579/579 tests, 82/82 files**, including all Persona, device, connector, extension, mesh, media, domain, experience, Inbox, Knowledge Archive and task suites plus the original Lark port and WeCom channel tests. Production/bootstrap targeted TypeScript check exits 0; targeted lint has 0 warnings/0 errors. Optional Go `test -count=1 ./...` passes with real registration/login, wrong-password and invalid-proof cases; `go vet ./...` exits 0. Owned-file formatting check (43 files, excluding the parallel-owned native/channel files) and `git diff --check` exit 0; Go formatting reports no changed files. A full app build or production installation was not performed.

Integrated regression additions: `latest-runtime.test.ts`, `daemon-bindings.test.ts`, `channel-runtime.test.ts`, `calendar-bindings.test.ts`, `experience-bindings.test.ts`, `extended-bindings.test.ts`, and `machine-bindings.test.ts`. These exercise actual original Lark SDK/store paths, SQLite replay/revocation, real child command execution, original native device queue confirmation/receipts/cancellation, configured Speech sessions, independent Inbox/KB receipts, saved Assistant snapshot refresh and HTTPS share-origin rejection, real SDK bytes loaded in a Node child, actual pinned OPAQUE binary metadata/digest checks, DSH history fixtures, and mesh loss/resume/revocation. Fixtures are not live-platform acceptance. Two new binding tests were first observed failing on missing implementation, then passed after their bindings were added. The final broad suite includes the subsequent local-database binding regression.

Reproduction from worktree root:

```sh
./node_modules/.bin/tsc -p packages/server/src/server/persona-parity/tsconfig.json --noEmit --pretty false
npm run lint -- packages/server/src/server/persona-parity packages/protocol/src/persona-rpc.ts packages/server/src/server/bootstrap.ts
git diff --check
```

From `packages/server` (the original process fixtures require this cwd):

```sh
../../node_modules/.bin/vitest run --config src/server/persona-parity/vitest.config.ts src/server/persona-parity src/server/device-tools src/server/connector-runtime src/server/extension-compatibility src/server/execution-mesh src/server/personal-media src/server/personal-domains src/server/personal-experience src/server/personal-inbox src/server/knowledge-archive src/server/personal-tasks src/server/channels/lark/lark-channel-service.originals.test.ts src/server/channels/wecom/wecom-channel-service.test.ts --reporter=dot
```

From `packages/server/src/server/persona-parity/passwordpake`:

```sh
go test -count=1 ./...
go vet ./...
```

SDK regeneration only when the SDK or bundled dependencies change: from the root run `node packages/server/src/server/persona-parity/generate-sdk.mjs`, then format/check the retained JSON. This was generated during implementation; no installation is part of preparation.

### Actual Gaps Versus Live Untested

Actual backend gaps: bootstrap has no original producer/authority binding for experience action cards, no existing authenticated cross-node transport to bind to `MeshContinuation`, and no native urgent-call effect backend. Their runtime ports and explicit RPC operations exist but these effects remain unavailable without a real authority. Native provider history is read-only; takeover/remote provider installation is not invented. Speech currently accepts exact PCM16 input, not Opus decoding/diarization. Remote iMessage exposes attachment metadata but no verified remote attachment-byte method. PAKE proves a provisioned credential only, not daemon login or remote-peer identity. SDK preparation is for the bundled Node runtime, not arbitrary extension code or automatic dependency installation.

Live untested: Lark/WeCom authorization and external delivery, real GitHub/mail accounts, configured SSH/remote Mac helper, Speech/LLM/TTS providers, actual iOS/macOS permission and calendar effects, installed native applications, public HTTPS review/share reachability, real provisioned PAKE credentials, signed market installation and authenticated multi-node mesh. Local tests and existing backend bindings do not establish any of these. No shared daemon was started or restarted.

## Historical Host Stage

The following reflects the earlier stage only. Its statements that channel/calendar/transcription/subscription ports were not supplied are superseded above; the previous test counts and blockers are retained for provenance.

Historical status: shared encoded transport and host-supported effects implemented. Native OS transport, channel-original delivery, calendar and subscription execution were explicitly gated at that point. No commit, installation, shared daemon, or restart.

## Host Effects Stage (2026-12-12)

- `assistant-effects.ts` sends only to an existing active Assistant conversation, using the original AgentManager durable queue and inputId. It checks owner/read/manage/workspace.write, Assistant labels, existing original ownership and permission actions. Original pending permissions and respondToPermission are exposed, without creating an Assistant or bypassing approval. Task-run-labelled, daemon-owned and archived conversations cannot use this adapter. Bootstrap resolves resources from the existing Assistant selection or enabled MCP/skill stores; it does not accept caller-supplied resource authority. Per-conversation transient UI resource overrides are not exposed by AgentManager and are not preserved by this binding.
- `mailSender` is a singleton original MailSendService. The enabled source, credential reference, owner/scope, exact From account and current daemon.manage authority are checked. Original MIME, SMTP uncertain outcomes and Sent-copy idempotency remain owned by that service.
- `media-effects.ts` uses createConfiguredNativeInfer's existing isolated no-tool provider for summaries/minutes, with strict structured output and citations checked against original source identifiers. Confirmed actions create actual local PersonalTaskStore todos with a separate additive SQLite receipt migration; no Agent is launched. Voice is an opt-in SpeechService artifact on the daemon filesystem, not delivered audio or a remote playable URL. Calendar, transcription and subscription adapters are not supplied by bootstrap.
- Native register/connect/disconnect/claim/receipt/enqueue/confirm/revise/reconcile route through one original DeviceToolsService. Claim and nextConfirmation are MUTATE because they persist state. Dedicated authenticated device identity plus independent original Agent permission and device opt-in are required. The runtime supports trusted `options.native`; bootstrap intentionally does not turn owner authentication into device authentication. Sweep/recovery and shutdown are wired.
- Health RPC operations bind a daemon-selected grant, preserve original HealthService active-grant checks and do not accept healthGrantId/permissions from JSON. Management requires an explicit additional opt-in. Ordinary personal-domain reads never gain health scopes.
- Signed market preview/commit/rollback/installed use the original ExtensionMarket. Execution verifies retained artifact/file digests and a signed relative executable entry; grants/runtime come only from daemon trust, not JSON. Original ExtensionCompatibilityService runs the real sandboxed process and brokers granted file/network operations. Revoked authority stops runs on a request and is checked by a one-second sweep; shutdown stops the original service. Executable availability still depends on the installed sandbox/runtime.
- Mesh reserve/renew/release/validateLease/history/mutate reuse ExecutionMesh, RuntimeBridge and LeaseRuntimeCoordinator. An explicit local node binding maps to actual existing AgentManager conversations. Original prompt queue, approval and cancellation are reused; provider takeover and remote process installation are not invented. Registration declares a node, not an attestation of a live platform; bootstrap creates no fake nodes or leases.
- Capability flags are owner/authority-sensitive for host effects. `mediaSummary`, `mediaVoiceArtifact`, `mediaCalendar` and `mediaSubscriptions` distinguish the bindings. Configured adapters are not evidence of provider availability, device OS permissions, external delivery or installed sandbox health. UI/client continue using the same two envelopes and protocol operation registry.

Current verification: 255 tests passed across 37 files in persona-parity, device-tools, connector-runtime, extension-compatibility, execution-mesh, personal-media and personal-domains. Run from `packages/server`, because three upstream process/browser tests resolve paths relative to that directory. The initial root-directory run had 252 passes and three path-resolution failures; the correct-directory rerun passed all 255. Targeted host/bootstrap typecheck, lint and formatting results are recorded after the final run below.

Final host-stage verification rerun: 255/255 tests, 37/37 files; owned production/bootstrap/session/client typecheck exit 0; targeted lint 0 warnings/0 errors; repository oxfmt check exit 0; git diff --check exit 0. No full workspace typecheck/build was repeated in this host-effects stage, and no production or external-platform acceptance is claimed.

Reproduction commands:

```sh
# From the worktree root
npx tsc --noEmit -p packages/server/src/server/persona-parity/tsconfig.json
npm run lint -- packages/server/src/server/persona-parity packages/protocol/src/persona-rpc.ts packages/server/src/server/bootstrap.ts
npm run format:check:files -- packages/server/src/server/persona-parity packages/protocol/src/persona-rpc.ts packages/server/src/server/bootstrap.ts
git diff --check
# From packages/server
npx vitest run --config src/server/persona-parity/vitest.config.ts src/server/persona-parity src/server/device-tools src/server/connector-runtime src/server/extension-compatibility src/server/execution-mesh src/server/personal-media src/server/personal-domains --reporter=dot
```

New deterministic integrations exercise original Assistant pending approval before an actual file write, owner/action rejection, durable queue replay, a real child-process effect through a lease-bound prompt, released-lease rejection, actual signed sandboxed extension JSON-RPC and brokered file writes, tamper/unsigned-entry rejection, real TLS SMTP MIME bytes with restart replay and source revocation, native confirmation/claim/receipt replay with a physical fixture file, strict media citations, actual persisted todo receipts and physical voice-artifact bytes. The native fixture file is not an OS clipboard acceptance claim. The TLS fixture's self-signed certificate exception exists only in test injection; daemon config does not accept it.

Specific remaining API contracts: LarkChannelService's adapter is private and its authorized safe-send path is not an exported originals-delivery port; WecomChannelService has no public authorized original read/send port. Supplying raw tokens or creating a parallel channel transport would bypass these boundaries, so neither is done. `OriginalsReadPort` already exists in connector-runtime but must be bound by each channel owner to a trusted account/credential reference and live original read authority. Inbox delivery needs the corresponding original send receipt and reconciliation port. Native transport admission must supply a distinct authenticated device principal bound to owner/device and an exact original Agent permission resolver. Calendar needs an authorized real calendar workflow with receipt/reconciliation, not ScheduleService reminders. Subscription recipes need a verified readonly original tool catalog plus live tool and delivery authority, not arbitrary workflow script execution. These contracts remain UNAVAILABLE until bound.

## App Contract

Requests are session messages with exactly these two forms (no top-level requestId):

```ts
{ type: "persona.query.request", payload: { requestId, module, operation, input? } }
{ type: "persona.mutate.request", payload: { requestId, module, operation, input? } }
```

Responses have the corresponding type and exact payload:

```ts
{ type: "persona.query.response", payload: { requestId, module, operation, result?: json, error?: { code, message } } }
{ type: "persona.mutate.response", payload: { requestId, module, operation, result?: json, error?: { code, message } } }
```

The daemon returns either a JSON result (void becomes null) or an error, echoing all three correlation fields. The outer WebSocket envelope remains `{ type: "session", message: ... }`.

Client entry points: `DaemonClient.personaQuery(module, operation, input?, options?)` and `personaMutate(...)`. Options: optional requestId and timeout. Clients check `supportsPersonaParity()` and the optional `server_info.features.personaParity === true`. This flag only appears when a runtime was passed to WebSocketServer; it is not proof that native or effect adapters exist.

Module names: personal-tasks, inbox, knowledge-archive, domains, device-tools, connector-runtime, personal-media, extension-compatibility, execution-mesh, personal-experience. Exact operation allowlists live in `packages/protocol/src/persona-rpc.ts` (`PERSONA_OPERATIONS`). Operation input shapes follow each module's protocol schemas, except owner/scope/principal/permissions fields MUST be omitted. `capabilities` is a query in every module. Never dispatch arbitrary service names or prototype properties.

## Authority And Wiring

- Session principal comes from authenticated admission sourceId, never clientId or input. Queries require daemon.read; mutations require daemon.manage. Session request scopes, live permissions, cleanup and source cancellation are checked.
- Scoped stores receive ownerId=principalId and scopeId=`personal:<principalId>`. Identity-bearing root fields are rejected rather than ignored. Owner-only original Agent and memory authority is not expanded to enrolled principals.
- Bootstrap adds all module migrations to the existing single `paseo.db`, constructs services once, starts archive/native recovery, and stops source adapters during existing daemon cleanup.
- Personal tasks launch with the task store's persisted Agent ID using real AgentManager. They require daemon.manage, workspace.write and an explicitly selected existing Assistant. No substitute main Assistant is created. Project-bound tasks are UNAVAILABLE without a trusted project admission adapter.
- The default interactive Agent owner is intentional: owner.kind=daemon invokes unattended auto-denial in AgentManager. Server-written personaRunId/personaTodoId/personaOwnerId/personaServerId labels bind lookup and control. Task-run approval remains through the existing session permission API; Persona's separate original-conversation approval adapter cannot approve a personaRunId-labelled task.
- Missing Assistant/provider admission fails before reserving a run. Uncertain lookup does not recreate/reload/resume an Agent. Results use actual Agent text and timeline links. Cancellation refusal is an error; stale task revisions cannot cancel an Agent.
- Inbox-to-todo conversion uses a durable idempotency/backlink table and the same daemon database transaction.
- Archive learning uses the existing owner-bound PaseoMemoryService adapter. Task evidence must reference an actual accepted review and accepted archive URI (`paseo-archive://record?sourceId=...&entryId=...&revision=...`), not a fabricated record.

## Explicit Opt-Ins

- `PASEO_PERSONA_GITHUB_TOKEN`: resolver available only for owner/personal:owner, credentialRef `daemon:persona-github`, and api.github.com. Source settings remain non-secret. Configuration does not fetch.
- `PASEO_PERSONA_MAIL_CONFIG_JSON`: daemon-controlled `{host,port,secure:true,auth:{user,pass}}`. Only matching source account and credentialRef `daemon:persona-mail` can use it. `PASEO_PERSONA_SMTP_CONFIG_JSON` has the same strict secure schema and must match the IMAP account; both enable the original SMTP sender. `PASEO_PERSONA_SENT_MAILBOX` defaults to `Sent`.
- Summary/minutes use the already configured `voiceLlmProvider` and `voiceLlmModel`, with current provider command/env overrides and disabled-provider checks. No fallback model or business Agent is created. `PASEO_PERSONA_VOICE_ARTIFACTS=1` enables local TTS artifacts through the existing SpeechService; missing synthesis returns UNAVAILABLE.
- `PASEO_PERSONA_HEALTH_GRANT_ID` binds an existing health grant. `PASEO_PERSONA_HEALTH_MANAGE=1` additionally permits grant management, subject to daemon.manage. Caller JSON cannot select a grant or add health scopes.
- `PASEO_PERSONA_EXTENSION_TRUST_JSON`: strict `{keys:{keyId:Ed25519PublicKeyPEM},packages:{packageId:{runtime:absolutePath,files:[{root:absolutePath,path,contribution,write}],network:[{contribution,origin,methods}]}}}`. At most 32 trusted keys; package grants default empty. Signed relative entry is resolved inside the retained bundle. No caller executable or grants are accepted.
- `PASEO_PERSONA_LOCAL_MESH_NODE` opts in the original local AgentManager adapter for that existing node ID. Node registration/heartbeat/reservation must still be supplied explicitly through original mesh operations. No remote provider transport or platform-health result is fabricated.
- `PASEO_PERSONA_CONNECTOR_POLL_MS`: default 0 (off); only integer intervals >=10000 activate polling. Only enabled sources are polled, with no overlapping scheduled sync per source. Removed credentials do not prevent daemon startup; sync reports missing adapters.
- `PASEO_PERSONA_BROWSER_ORIGINS`: comma-separated paired extension origins. The browser router uses the existing listener before global JSON parsing/bearer middleware, owns CORS, a bounded body, and verifies the current daemon password before resolving owner identity. Routes: `/api/connector-runtime/browser/identity` and `/batches`.
- `PASEO_PERSONA_REVIEW_ORIGIN`: explicitly configures the existing-listener `/persona-review` capability portal. The native handler enforces host/origin, bounded bodies and expiring/revocable invitation tokens. No new HTTP listener is created.

Pinned connector dependencies and type packages are in packages/server/package.json and the root lockfile. Lockfile resolution used package-lock-only with ignored scripts; no packages were installed. The deepmerge devOptional removal is required because mailparser's production html-to-text dependency now uses it.

## Unavailable Capabilities

Bootstrap still leaves original inbox delivery and Lark/WeCom originals, native OS transport, calendar, subscriptions, transcription, urgent calling and reconciliation unbound. Host-supported effects above are no longer blanket-unavailable. Read/local storage capabilities remain independent. Live external credentials, real OS permissions, remote mesh and production daemon behavior have not been tested. Voice receipts refer to local artifacts, not channel delivery.

## Verification And Blockers

The previous integration stage reported 17 passing runtime/adapter tests: encoded registered request/response schemas, ten module capability/whitelist checks, durable store mutations, wrong-lane/prototype operations, trusted owner/scope checks, cross-owner reads, read/manage restrictions, missing adapters, SQLite close/reopen, removed credentials at restart, real AgentManager with deterministic provider, pending original permissions, stale control, authorized cancellation, timeline evidence and idempotent launch; real GitHub resolver with mocked HTTP, inbox persistence, replay and revocation. Those unchanged suites were not rerun during this transport continuation.

20 transport regressions pass across delivery.test.ts, client.test.ts and encoded-transport.test.ts. The encoded in-process transport uses the real PersonaParityRuntime, SQLite, modern SessionDelivery and DaemonClient with the generated validator, without a Persona-specific runtime-Zod bypass. It verifies all ten capability queries, a persisted task mutation/list query, remote UNAVAILABLE/FORBIDDEN errors, source isolation, nested requestId/module/operation/lane correlation, JSON object/array/null results, omitted input, capability and wrong-lane rejection before sending, deadlines, disconnects, malformed replies, detached sources, and existing conventional/exceptional/status/rpc_error behavior.

The stale generated-validator import crash was reproduced and resolved by regeneration. A further recursive z.json() codegen failure was reproduced with nested object results: generated recursion called the entire session-message validator on JSON children. Persona now follows the existing JsonWireValueSchema pattern in messages.ts. Serialized values retain their JSON TypeScript type; wire schemas tolerate unknown future fields. Runtime dispatch itself JSON-serializes results before delivery. Generated metadata has 497 message validators; formatted defaults are unchanged.

Protocol generation/build and the client build pass. Targeted lint reports 0 warnings/errors, targeted formatting and git diff --check pass. The complete npm run typecheck ran twice after builds, including the final transport changes. Protocol, client, server, app and every other workspace check pass except the plugin example dependency failure below.

Commands from worktree root:

```sh
npm run generate:validators --workspace @getpaseo/protocol
npm run build --workspace @getpaseo/protocol
npm run build --workspace @getpaseo/client
npm run typecheck
./node_modules/.bin/vitest run --config packages/server/src/server/persona-parity/vitest.config.ts packages/server/src/server/persona-parity/delivery.test.ts packages/server/src/server/persona-parity/client.test.ts packages/server/src/server/persona-parity/encoded-transport.test.ts --bail=1
npm run lint -- packages/server/src/server/persona-parity packages/server/src/server/session/owned-subscriptions/replies.ts packages/protocol/src/persona-rpc.ts packages/client/src/persona-rpc-client.ts packages/client/src/daemon-client.ts packages/client/src/daemon-client-core.ts
```

## Parent Handoff

The only remaining full-workspace error is:

```text
plugin-examples/markdown-panel/client/web.ts(25,59): error TS2307: Cannot find module '@codemirror/lang-markdown' or its corresponding type declarations.
```

It fails @getpaseo/plugin typecheck:examples and makes the root command exit 2. Full output is /private/tmp/paseo-persona-parity-20261212-typecheck.log. No errors remain in owned files. Route this dependency issue to the plugin example owner; no installation or edits outside the granted scope were attempted.

Root app callers can use the exact personaQuery/module/operation/input/options and personaMutate signatures above. No top-level requestId is emitted. Shared transport blockers are resolved, but this is encoded in-process acceptance, not live WebSocketServer, native-device, external-provider or production-daemon acceptance. No full test suite was run.
