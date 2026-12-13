# Persona Source Coverage Audit

Date: 2026-12-12. Scope: `/private/tmp/paseo-persona-parity-20261212`, compared with `docs/persona-feature-matrix.md`, Tasks 1-10 in `docs/superpowers/plans/2026-12-12-persona-parity.md`, and `/Users/bytedance/paseo/persona`.

This is a read-only source audit, not runtime acceptance. No tests, builds, installs, credential operations, or shared-daemon operations were run. Only this document was written. Existing dirty and untracked implementation files were included. Evidence documents were leads, not proof; unchecked plan boxes were not treated as absent code.

Result: 113/113 unique matrix IDs classified, Tasks 1-10 cross-checked, 22 prioritized remaining gaps plus narrow native parity details. Source coverage is substantial but full implemented-feature/UI parity is not complete.

## Classification

- **Reused (R):** existing Paseo production behavior covers the stated portion; no duplicate migration is required.
- **Source implemented + wired (W):** implementation has a production caller and the relevant usable UI or native entry. This does not assert successful live-platform acceptance.
- **Missing source (M):** an implemented original Persona behavior lacks its implementation, production binding, or required UI consumer. Backend-only implementation is described explicitly, not counted as wired.
- **Platform unverified (U):** real adapter and wiring exist, but platform execution is not established by this source audit. Missing environment variables, credentials, permissions, signing, or tools alone are not M.
- **Excluded (X):** original behavior is merely planned, a placeholder, or depends on external source not present in the original tree. Not a migration source gap.

Rows can have multiple states for different behaviors. W applies only to the identified portion, not an entire compound row with remaining M items.

## Prioritized Remaining Source Gaps

### P1: Assistant, Tasks, Inbox, And Knowledge

1. **New UI Todos cannot launch through the shipped execution binding (A02/A03/A05, B05; Tasks 1-2).** `packages/app/src/personal-assistant/tasks.tsx:110-118` creates Todos without `assistantId`; its edit form only edits title/description. `packages/server/src/server/persona-parity/agent-execution.ts:42-48` requires an existing selected Assistant. The route passes Agent conversation IDs, not Assistant selection (`packages/app/src/app/h/[serverId]/persona.tsx:80-102`). The execution adapter itself is real and wired in `bootstrap.ts:2747-2752`; the gap is selection/admission, not provider credentials. Project-linked execution additionally always rejects without `resolveConfig`, which bootstrap does not supply. Expert choice, parent-child delegated custody and completion back to the main Assistant are not supplied by independent run receipts. Original: `server/internal/assistant/tasks_start.go`, `dispatch.go`.

2. **The main Assistant experience and task supervision are not integrated (A01/A03/A04/A05; Tasks 1-2).** `tasks.tsx:43-72` opens a separate Agent route and shows only a permission count. It does not put the dock, cross-task Needs-you feed, evidence review, or child permission mirrors into that chat. `assistant-effects.ts` safely routes original conversation send/permissions; `action-effects.ts:70-149` produces tool-only cards for original Assistant conversations and explicitly excludes Persona task runs. These cover real original permissions, but not Persona's main-conversation mirror behavior or automatic supervise/review/return loop. The task store has manual review/rework/park/recover state and evidence; those should not be reported absent. Original: `assistant/tasks.go`, `approval_mirror.go`, `supervise_review.go`.

3. **Inbox AI summaries and classification are not host-bound (B02/E17; Task 3).** `personal-inbox/classification.ts:13-16` only accepts tier/reason, not summary; without a classifier it returns FYI (`:45`). `persona-parity/runtime.ts:306-344` and its connector Inbox use no classifier. `connector-runtime/github-connector.ts` computes triage/settlement metadata, but generic ingest does not consume those decisions. Rule/manual tiering, folders, mute, and versioned actions do exist. Original `assistant/inbox_triage.go:55-57,317-345` implements model tier plus one-line summary and retriage.

4. **Knowledge ingestion is not connected to ordinary sources or Agent context (C01-C04/C07/E10/E17; Task 4).** `knowledge-archive/archive-service.ts:206` implements durable ingestion, attachment staging, cursor commit and catalog contributions. `archive-api.ts` exposes readers/settings/corrections/learning, not ingestion. `runtime.ts:924-928` binds access with empty project/Assistant sets and forces new sources to owner scope (`:950`). Configured connector sync feeds Inbox only (`connector-runtime/configured-sources.ts:191-205`); the only production `runtime.archive.ingest` caller found is subscription KB delivery in `persona-parity/configured-media.ts:248`. There is no general document/directory/history importer, continuous connector-to-KB archive loop, or injection of this KB into existing Agent resource/context construction. Search/catalog/forget and existing-memory learning are implemented and should be credited. Original: `assistant/knowledge/kb.go` (`ExtraDirs`, archive loop), `kb/ingest.go`.

5. **Todo deadline/reminder delivery and Someday UI are absent (B05; Task 1).** `personal-tasks/task-store.ts:457` and `task-service.ts:131` implement claim-once reminders, with persistence and rescheduling. They have no production caller in the runtime/bootstrap, no notification delivery, and no RPC entry in `runtime.ts:859-887`. `tasks.tsx` exposes due time and priority but not reminder/Someday editing or filtering. This is backend-only coverage, not an absent reminder store.

6. **Inbox automated follow-up is missing (B04; Task 3).** Explicit version-bound conversion, backlinks, replies, forwards and reconciliation exist in `personal-inbox/external.ts`, `external-store.ts`, and `runtime.ts:888-920`. The runtime Todo adapter creates an independent unbound Todo; there is no original-style source-change settlement, automatic forwarding to an existing waiting task/Agent, or follow-up custody chain. Original `assistant/inbox_forward.go` and `inbox_todo.go` implement those behaviors. A backlink is not that automation.

### P1: Native Interaction And Media Consumers

7. **The native urgent-call consumer is missing (D14/N24/N30; Tasks 7-9).** `persona-parity/call-host.ts` is a real durable original-session call host, wired by `bootstrap.ts:2698,2790-2791`; it queues native signals and requires native answering/voice-ready/notification receipts. Neither `packages/app/src/native-persona/host-runner.ts` nor the standalone Apple/Harmony clients consume this call signal queue, ring/answer it, or provide correlated voice-ready acknowledgements. The management UI in `personal-assistant/media.tsx:619-729` creates/dispatches/cancels calls, not the receiving phone experience. Do not label the call backend a stub or confuse `system.call` URL opening with pickup.

8. **Standalone voice is a mode switch, not bidirectional native audio (N24/N03/N04; Tasks 7-9).** `native/persona/apple/Sources/PersonaSurfaces/WebSocketSession.swift:215-221` sends `set_voice_mode` and checks acceptance. `SessionView.swift`, `CarPlayScene.swift`, and `AssistantIntents.swift` call it, but there is no microphone/audio-frame/playback implementation or system communication/audio-ownership binding in these targets. Original uses LiveCommunicationKit; CallKit must not be assumed to be the required migration API. Existing Expo Paseo voice remains reused. Native recording via `NativeRecording.swift` is real and separate; its presence does not supply voice-call streaming.

9. **Screen/control and physical iPhone paths are not wired (N17-N19; Task 8).** Real ScreenCaptureKit/H264 and Mac CGEvent/AX implementations exist in `native/persona/apple/Sources/PersonaScreen/{ScreenCaptureSource,MacScreen}.swift`. `Targets/Mac/DesktopApp.swift:28-34` casts the active session to `PaseoNativeScreenTransport`, but `WebSocketSession.swift` does not conform and its `authorized` switch (`:112-124`) never grants screen operations. There is no production remote video viewer or caller of the Mac AX/input methods. `MacPhoneBridge.swift:22-25` explicitly rejects physical iPhone mode. The original physical bridge source is present at `persona/native/iphone-bridge/src/{main,ops,device,run}.rs` and `server/internal/modules/phone-extra/iphonectl/`; this is a migration gap, not unavailable external source. Preserve the genuine capture/control adapters as backend-only, platform-unverified source.

### P2: Domain And Runtime Integration

10. **Domain management is not Agent behavior (D01-D03/D06-D09; Task 5).** `personal-domains/directions.ts` persists linked task/Agent IDs, manual goals and manager succession; it does not validate or aggregate the linked authoritative task/Agent state or transfer their ownership/execution. Fact/rule/tone/page CRUD and version history exist, with UI in `personal-assistant/domains.tsx`. No production caller resolves these books/cards into Agent prompts, synchronizes Codex goals, or runs page watch/routine/alert automation. The RPC/UI management implementation is W for those operations, not full manager/context/automation parity.

11. **IMAP attachment and multi-account/watch wiring is incomplete (E15-E16; Task 6).** `mail-connector.ts:77-79` refuses messages with attachments without `MailArtifacts`; `daemon-ports.ts:193-204` constructs the real adapter without that store. A single daemon mail credential is accepted, so the generic multi-source registry does not provide multiple distinct mail accounts. IDLE watching is implemented (`mail-connector.ts:269`, `configured-sources.ts:225`) but has no production start caller; bootstrap only optionally polls. SMTP/MIME and Sent append are real adapters (`daemon-ports.ts:106-129`, `mail-send.ts`) and must not be counted absent merely for missing configuration. SMTP approval semantics need comparison with the original owner-decision gate, separately from daemon mutation permission.

12. **Resident/external runtimes are not covered by the generic bridge (E25-E29/E32; Task 6).** `execution-mesh/runtime.ts` has durable mutation/history protocol, and existing Paseo providers are reused. Bootstrap's executable mesh adapter is only `paseo` (`:2851-2857`). `provider-history.ts:73-115` binds Dsh exported snapshots and Cursor disk history read-only, with `takeover:false` and rejected mutations. `execution-mesh/native.ts:206` has an Antigravity remote probe but no production caller/configuration. No original resident socket/watch SDK, Dsh native session/child takeover, Antigravity remote identity isolation, or herdr/Orca/Tern-specific adapter is supplied. External engine installation is U only after a real binding exists, not a substitute for one.

13. **Package-node deployment coordination is backend-only (E37/E40; Task 6).** `execution-mesh/coordinator.ts:76-363` implements retained package identity, fencing, install/stop/reconcile/upgrade ledger, but `PackageNodeCoordinator` has no production instantiation outside tests. `runtime.ts:1354-1496` exposes node/pool/reservation/history/connection operations, not package activation/upgrades. No corresponding package-node deployment UI or real remote install/health/rollback port is bound. Existing CLI daemon deployment remains reused, not evidence that this coordinator runs.

14. **Extension host contributions and catalog browsing are incomplete (E06/E08/E41/E42; Tasks 6/8).** Signed Git/HTTPS/OCI artifact acquisition, dependency preview/commit, retained rollback, sandbox, contribution scopes and actual extension invocation exist. `runtime.ts:259` constructs `ExtensionCompatibilityService()` with an empty host-method registry. Typed `capabilities.ts` helpers for secret/cloud/offload/code_intel/shortcut/widget do not wire those to production host services or system Widgets/Shortcuts. `personal-assistant/extensions.tsx:76-79` accurately states the absence of all-market/installed/retained-version enumeration; UI requires manual package ID and Base64 signed catalog. This is not the original browsable market experience.

### P2: Experience And Remaining Native UI

15. **Cards, avatar animation and offline demo are not integrated into the main product chat (V01-V03; Task 10).** The live route renders management forms in `personal-assistant/experience.tsx`, not `PersonalExperienceChat` in the real Agent timeline. Original tool-decision cards do have a real delivery port (`action-effects.ts`, `experience-delivery.tsx`); arbitrary form/live/HTML response generation and continuous submissions are not wired to original Agent output. Avatar packs/files have real bootstrap/RPC wiring and a PNG preview (`experience-settings.tsx`), but no original animated activity-state/tier/independent-theme chat integration; bootstrap supplies no tier-source board resolver. `personal-experience/DemoScreen.tsx` is an isolated no-daemon component, but is not an independently reachable route; the Persona route requires daemon connection before its demo toggle is available. Existing Paseo plugin themes are R, not a V06 source gap.

16. **The new Assistant-share flow lacks a user-openable page/link and image export (V04; Task 10).** Original-bound snapshots, revocation/expiry, and HTTP handler are implemented. `experience-sharing.tsx:130-139` explicitly exposes an Authorization-Bearer read endpoint, not a public webpage URL. There is no new share-image renderer/export flow. Existing `agent-share/agent-share-service.ts` and `agent-share/agent-share-dialog.tsx` remain R for original Agent sharing; this finding is not a claim that Paseo has no sharing. Do not confuse the distinct working review portal with reply/conversation sharing.

17. **Richer reviewer UI and Harmony live surfaces are incomplete (V05/N29; Tasks 9-10).** The independent review portal is real and mounted; owner UI supports quotes/threads/resolution/supersession. `personal-experience/portal-page.ts` renders flat comments and an add-comment textarea, but not reviewer quote selection/thread replies and richer handling history. Harmony `LiveSurface.ets` calls real LiveViewKit APIs, but has no production constructor/caller and `EnrolledTransport.ts` does not grant `surface.liveview`. `SurfaceStore.ets:22-27` implements authoritative refresh and Form updates, but no production caller invokes `SurfaceStore.refresh`; FormAbility only registers forms and reads the store. The Widget therefore remains a placeholder/stale projection rather than a connected snapshot surface.

18. **Android Accessibility and Health Connect lack host execution bindings (N10/N20; Task 8).** `packages/app/modules/persona-device/android/src/main/java/sh/paseo/persona/PersonaAccessibilityService.kt:20-155` contains real bounded tree, screenshot, gesture, text and safety-gate code. No production code installs its `authorized`/`deviceConfirmation` callbacks or calls its operations; `AndroidDeviceAdapter.kt:12-28` neither advertises nor dispatches screen tools. Android Health Connect has no adapter in that module. Original `android/platform/phonetools/src/main/kotlin/persona/platform/phonetools/{Health,HealthRecords}.kt` and `control/PhoneControlRuntime.kt` are real source, not missing external engines. Apple HealthKit's much richer `HealthExtendedAdapter.swift` is separately implemented and host-dispatched; do not mark Apple health absent.

19. **Native video attachment preparation and playback are absent (N25; Task 7).** Original `apple/Persona/Views/Chat/VideoAttach.swift:100-140` implements upload-cap-aware H.264 presets, backed by `VideoFileView.swift` and `VideoCards.swift`. New `personal-assistant/media.tsx:151-187` accepts an MP4 as an imported recording segment, not a chat video attachment. Existing generic attachment upload is R; there is no migrated native Photos video selection, cap-aware transcode/progress, or video-card playback consumer in `SessionView.swift`. Screen H.264 encoding is a different feature.

20. **Generic Channel and automatic mesh discovery are not wired (E11/E36; Tasks 3/6).** `connector-runtime/channel.ts:28-105` enforces real thread/file/approval capabilities but has no production `createConnectorChannel` caller. Existing Lark/WeCom services and `daemon-channels.ts` are real original read/reply/forward bindings; their presence is not a generic Channel transport binding. `execution-mesh/service.ts:446-510` stores manually supplied pinned peers and validates forwarding; `runtime.ts:1462-1463` only invokes that RPC. There is no LAN discovery advertiser/browser or automatic peer-link lifecycle for this mesh. Original `server/internal/hub/mesh_discovery.go:17-41,109-150` actually runs mDNS and maintains discovered hubs. Existing Paseo Hub/host topology remains R.

21. **Knowledge map UI and task-acceptance learning integration remain missing (C03/C06; Tasks 1/4).** `personal-assistant/knowledge.tsx:66-84` exposes paginated entities and knowledge points, not the original `web/src/views/knowledge/KnowledgeMap.tsx` topic/subtopic outline and relationship visualization. This is distinct from excluded C08's arbitrary semantic graph. The learning proposal/read/accept/reject/undo API and existing memory adapter are real, but task acceptance has no production call into archive learning; manual proposal creation is not automatic acceptance-to-experience capture.

22. **Mail compose/reply and original model-send decision consumers are missing (E16; Task 6).** Original `apple/Persona/Views/Mail/MailViews.swift:350-409` implements compose/reply/send UI, and `server/internal/modules/mail/mcp.go:184-201` calls the per-message approval callback before sending. New `persona-parity/runtime.ts:1114-1119` directly dispatches `MailSendService` after From/account authorization; its `:393-410` authority binding checks owner/manage/source, not an approved original message decision. `MailSendRequestSchema` has no approval reference, and `UI/connectors.tsx`/`source-queries.tsx` contain no sendMail/recipient/subject composer. SMTP/MIME/claim/Sent behavior is real backend/RPC coverage, but no equivalent model-send decision or product compose/reply consumer is wired. This is a coverage finding, not a claim of demonstrated unauthorized exploitation.

## Row Ledger

Paths below are relative to the audited worktree unless prefixed **Original**. `S` abbreviates `packages/server/src/server/`; `UI` abbreviates `packages/app/src/personal-assistant/`; `Apple` abbreviates `native/persona/apple/`; `Tools` abbreviates `packages/app/modules/persona-device/`. File/function references are source evidence, not test results. U means this audit establishes no live-platform acceptance; it does not assert earlier evidence was false. Mixed states deliberately avoid whole-row completion percentages.

For native adapter references, `Tools/apple/.../<file>.swift` means `packages/app/modules/persona-device/apple/Sources/PersonaDeviceCore/<file>.swift`; `Tools/android/.../<file>.kt` means `packages/app/modules/persona-device/android/src/main/java/sh/paseo/persona/<file>.kt`. Original source paths resolve beneath `/Users/bytedance/paseo/persona`.

### A: Assistant And Tasks

| ID | State | Source / UI disposition |
| --- | --- | --- |
| A01 | R + M | Existing Assistants and Agent chat reused; `UI/tasks.tsx` opens separate chat. Main Assistant dock/feed in that chat missing (gap 2). |
| A02 | W + M | `S/personal-tasks/{task-store,task-service}.ts`: editable/published plans, independent receipts and per-item execution. `UI/tasks.tsx` plan UI exists; new Todo Assistant admission missing (gap 1). |
| A03 | R + M | Existing providers reused; `S/persona-parity/agent-execution.ts` launches original Agents, but picks first provider. Expert selection, delegated child custody and main completion return absent (gaps 1-2). |
| A04 | R + W + M | Original permission API and `S/persona-parity/assistant-effects.ts`/`action-effects.ts` wired. `UI/experience-delivery.tsx` original decisions exist; Persona child-to-main mirrors absent (gap 2). |
| A05 | W + M | Task service and `UI/tasks.tsx` implement evidence/review/rework/wait/park/recover; automatic supervision, main feed and launch selection incomplete (gaps 1-2). |
| A06 | W | `S/personal-tasks/task-store.ts`: versioned dependencies, part_of/after, cycle rejection, accepted completion unlocking; `UI/tasks.tsx` dependency and review controls. Not evidence of automatic model decomposition. |

### B: Inbox And Personal Todos

| ID | State | Source / UI disposition |
| --- | --- | --- |
| B01 | W + U + M | `S/connector-runtime/configured-sources.ts`, `S/persona-parity/{daemon-channels,daemon-ports,daemon-machines}.ts` feed Inbox; `UI/{inbox,connectors,source-queries}.tsx` exist. General local/cloud document ingestion absent; mail attachment gap 11. |
| B02 | W + M | Ordered/manual tiers, folders/mute/history in `S/personal-inbox/{classification,store}.ts` and `UI/inbox.tsx`; model classification and one-line summary not bound (gap 3). |
| B03 | W | `S/personal-inbox/service.ts`/store implement merge/split, versioned batch Done and operation Undo; `UI/inbox.tsx` exposes them. |
| B04 | W + U + M | External operation ledger/reconcile and explicit Todo backlinks/reply/forward UI exist (`S/personal-inbox/external*.ts`); original waiting-task/source settlement automation missing (gap 6). |
| B05 | W + M | Standalone Todos, due/priority/relations/history/manual complete/reopen exist in task store/UI. Reminder delivery and Someday UI missing; execution admission gap 1 (gap 5). |

### C: Knowledge And Memory

| ID | State | Source / UI disposition |
| --- | --- | --- |
| C01 | R + W + M | Existing Project/memory reused. Archive records/sources UI and `S/knowledge-archive/archive-service.ts` real; directory/cloud-doc import and Agent-resource injection absent (gap 4). |
| C02 | W + M | Durable body/attachments/cursor ingestion core exists; subscription delivery calls it. Ordinary connector history/archive pipeline absent (gap 4). |
| C03 | W + M | Catalog entity/alias/point/source contributions and list/correction UI exist; authoritative Project context and original topic-map/outline UI missing (gaps 4/21). |
| C04 | W | `S/knowledge-archive/{archive-service,archive-api}.ts` search/rebuild and `UI/knowledge.tsx` search/detail are wired. Available corpus still limited by C01-C02. |
| C05 | R + W | Existing memory services reused; `S/persona-parity/runtime.ts` supplies archive-learning adapter and `UI/knowledge.tsx` proposal/audit controls. No duplicate memory engine required. |
| C06 | W + M | Learning review/accept/reject/undo/read audit implemented; no accepted-task-to-learning production trigger (gap 21). |
| C07 | W + R + M | Source disable/forget/cross-scope filtering/audit implemented; existing host sync reused. Archive-specific cross-machine replication and Project/Assistant access binding absent (gap 4). |
| C08 | X | No original general-purpose semantic memory graph engine/traversal UI established. Original topic knowledge map is implemented and accounted under C03, not excluded here. |

### D: Domains, Media, And Reviews

| ID | State | Source / UI disposition |
| --- | --- | --- |
| D01 | W + M | `S/personal-domains/directions.ts` and `UI/domains.tsx`: direction tree/owners/links; authoritative task/Agent aggregation missing (gap 10). |
| D02 | W + M | Manual goals CRUD/status exists; original Codex/Agent goal synchronization/context not bound (gap 10). |
| D03 | W + M | Manual succession and handoff event store/UI exist; real linked Agent/task ownership/execution transfer missing (gap 10). |
| D04 | X + R | Original `docs/assistant/manager-handover.md:38,841-868` describes future hot-handover rollout and current bounded-wait stopgap. Do not demand planned exec manager protocol; existing Paseo lifecycle remains reused. |
| D05 | R + W + U | Existing connected-host runtime plus `S/execution-mesh/{service,continuation}.ts` and `UI/mesh*.tsx` implement pools/sticky/quota/reservations; runtime reachability unverified, package activation separately E37/E40. |
| D06 | W + M | Typed fact slots/expiry/replacement/history and book UI exist (`S/personal-domains/`, `UI/domains.tsx`); Agent fact context missing (gap 10). |
| D07 | W + M | Rule roles/version/review and UI exist; rulebook Agent injection missing (gap 10). |
| D08 | W + M | Tone inheritance/bindings/explicit none and UI exist; actual conversation prompt binding missing (gap 10). |
| D09 | W + M | Pages Keep/version patches/readings/watch/routine/alerts data/UI real; live watch/routine/alert executor missing (gap 10). |
| D10 | W + U + M | Dedicated grant-scoped health CRUD and `UI/health.tsx` real, Apple OS tools separately N10; Agent health-context injection not supplied by domain CRUD (gap 10). |
| D11 | W + U | `S/personal-media/{recordings,api}.ts`, configured transcription/minutes effects, `UI/media*.tsx` provide segments, transcript/speakers/materials/versioned minutes. Native capture credited N22; meeting audio AI gaps N23/N24. |
| D12 | W + U | `S/personal-media/{reviews,invalidation}.ts`, `S/persona-parity/media-effects.ts`, `UI/media.tsx`: chunked day review/gaps/cache and confirmed actions. Model reachability not source absence. |
| D13 | W + U | `S/personal-media/weekly.ts`, `S/persona-parity/{weekly-effects,calendar-effects}.ts`, `UI/media.tsx`: multi-source/timezone/voice/scheduling bindings; live model/calendar acceptance separate. |
| D14 | W + M + U | Durable urgent rules/attempts/cancel/fallback and `S/persona-parity/call-host.ts` wired; `UI/media.tsx` management exists. Receiving native answer/audio-ready consumer missing (gap 7). |
| D15 | W | `S/personal-domains/` deterministic office exports and `UI/domains.tsx` export download wired; no external Office installation prerequisite inferred. |
| D16 | W + U | `S/personal-media/subscriptions.ts`, `S/persona-parity/configured-media.ts`, `UI/media.tsx`: recipes/cursors/poll/push/health/KB delivery real. Concrete source/model credentials unverified. |

### E: Extensions, Connectors, And Execution

| ID | State | Source / UI disposition |
| --- | --- | --- |
| E01 | R + W | Existing plugin SDK plus `S/extension-compatibility/{persona,process}.ts` and `S/persona-parity/{sdk-package,sdk-bundle.json}` provide language-neutral JSON protocol/schema and exported SDK artifacts; not a claim every third-party binary is installed. |
| E02 | R + W | Contribution/schema compatibility and authority installed through runtime; `UI/extensions.tsx`/`extension-view.tsx` actual contribution invocation/rendering. |
| E03 | W + R + M | Declarative expression/view renderer and `UI/extension-view.tsx` work; existing plugin UI reused. Main-chat live/HTML output binding not supplied (gap 15). |
| E04 | W | `S/extension-compatibility/{sandbox,process,authority}.ts` scoped file/network/process boundaries with runtime invocation; no permission-free execution counted. |
| E05 | R + W | Contribution principals/scopes/revoke and existing daemon authority reused in runtime; `UI/extensions.tsx` grant/revoke controls. |
| E06 | W + M + U | `S/extension-compatibility/{market,archive}.ts` Git/HTTPS/OCI acquisition and install UI work; all-market browsing UI missing (gap 14). External reachability U. |
| E07 | W + U | Signed keys/rotation/digest verification in market code/runtime; signed catalog supplied through `UI/extensions.tsx`. Key/configuration availability U, not M. |
| E08 | W + M | `installation-plan.ts`/market retained dependency preview/commit/rollback real; manual package-ID UI, no browsable installed/retained version enumeration (gap 14). |
| E09 | W + U | Registry/SPI/source queries/actions/history/artifacts in `S/connector-runtime/` and `UI/{connectors,source-queries}.tsx` real. Adapter-supported operations only; universal adapter support not implied. |
| E10 | W + U + M | Source sync feeds Inbox with original permission gates; generic archive core exists but ordinary connector-to-KB pipeline absent (gap 4). |
| E11 | R + M | Original Lark/WeCom thread/approval/file behavior reused. Generic `createConnectorChannel` core has no production transport caller (gap 20); original connectors advertise their limited real read capabilities. |
| E12 | R + U | Existing `S/channels/lark/lark-channel-service.ts` event/Agent/progress/approval flow retained; platform scope/subscription acceptance separate. |
| E13 | R + W + U | Existing Lark user session/search/read/recall preserved; `S/persona-parity/{daemon-channels,channel-originals}.ts` configured source/transport identity binding real. Enterprise send-as-user restrictions not source gap. |
| E14 | R + U | Existing Lark permission verifier/rule tree/dedupe remain production services; no second scope engine required. |
| E15 | W + M + U | Real IMAP search/folder/read/IDLE adapter and source UI; missing artifact-store, distinct multi-account credentials and production watcher start (gap 11). |
| E16 | W + M + U | `S/connector-runtime/mail-send.ts`, `S/persona-parity/{daemon-ports,runtime}.ts` bind MIME/SMTP/Sent and receipt flow. Original model-send decision and compose/reply UI consumers missing (gap 22); credential absence is not M. |
| E17 | R + W + U + M | Real GitHub notifications/issues/pulls/comments/files/reviews adapter and query UI; metadata AI triage ignored by generic ingest and ordinary KB archive missing (gaps 3-4). |
| E18 | R + W + U | Existing GitHub/forge login/write machinery plus configured actions/approval/reconcile registry reused; supported actions only, not arbitrary GitHub mutation parity. |
| E19 | W + U | `S/connector-runtime/{imessage-connector,remote-imessage}.ts` and `S/persona-parity/daemon-machines.ts` supply real local reader/approved remote command adapter; source query UI. Full Disk Access/wrapper reachability U. |
| E20 | X | Original contains MTProto session transport contract/schema/UI tests, not its full external runtime. No implemented main-tree MTProto migration gap inferred. |
| E21 | X | Original `server/internal/extmgr/wechat_migration_test.go:9-35` requires installed external package. Personal WeChat is not WeCom and is not included source. |
| E22 | R + W + U | Existing `S/channels/wecom/` onboarding/events/cards retained; configured Originals connector bound. No original same-service WeCom implementation to duplicate. |
| E23 | W + U | `packages/browser-extension/` MV3 client, authenticated pairing/revoke and `S/persona-parity/runtime.ts` browser endpoints present; external browser installation/live permission U. |
| E24 | W + U | MV3 selected text/annotations/screenshots/durable batch draft flow and `S/extension-compatibility/browser.ts`/capture receipts real; not merely Electron capture. |
| E25 | R + M | Existing provider/plugin SDK reused. `S/execution-mesh/runtime.ts` generic bridge does not implement original `integrations/runtime-sdk/` resident socket/watch/history process binding (gap 12). |
| E26 | R + W + M + U | Existing Dsh command runner and configured read-only native history real; native session/child takeover/mutation bridge missing (gap 12). |
| E27 | R + W + U | Existing `plugins/antigravity-provider/server/provider.ts` ACP/catalog/modes and original Paseo timeline history adapter retained. Does not imply native IDE/remote session takeover; E28 separate. |
| E28 | M + U | `S/execution-mesh/native.ts` remote flag probe exists but has no production configuration/caller/session identity binding (gap 12). U applies to probe/engine execution, not absent wiring. |
| E29 | R + W + M + U | Existing Cursor ACP and `configuredNativeHistory` read native disk history; conditional existing IDE takeover explicitly rejected (gap 12). |
| E30 | R + U | `plugins/hermes-provider/server/provider.ts` and existing provider lifecycle/catalog/modes reused. Engine installation not a new source requirement. |
| E31 | R + U | `S/agent/providers/kiro-acp-agent.ts` and existing ACP lifecycle reused; no duplicate Kiro provider migration needed. |
| E32 | R + M + U | Existing connected-hosts/providers reusable; original concrete Orca terminal/engine bridge (`server/internal/orcart/api.go`, `devices/engine.go`) not bound through new mesh (gap 12). External engines themselves U. |
| E33 | X | Arbitrary remote provider service is not implemented by the original generic protocol; existing placeholder is not a supported engine. Concrete missing adapters remain E25-E32, not excluded. |
| E34 | R + W + U | Existing Paseo daemon/Hub/connected-host authority topology preserved; explicit new mesh state/RPC/UI added. No wholesale PostgreSQL Hub migration required. |
| E35 | R + W + U | Existing `S/connected-hosts/` flow control plus `S/execution-mesh/{service,continuation}.ts` candidate pin/ranking/fencing/continuation and mesh UI real. Actual multi-host path acceptance U. |
| E36 | W + M + U | Manual peer/group/center/term/pin/TTL/forward RPC and `UI/mesh.tsx` real; automatic discovery and peer-link lifecycle missing (gap 20). |
| E37 | M + U | `S/execution-mesh/coordinator.ts` package/version/lease/fencing core real, no production coordinator/ports/UI (gap 13). Platform execution U for core only. |
| E38 | R + W + U | Existing QR/Noise identity retained; password PAKE broker/protocol/UI bound in runtime/mesh UI. Live TLS/QR/platform acceptance U, not M. |
| E39 | R + W | Existing Hub/host-execution permissions plus native admission and extension scopes remain required at operations; no duplicate permission decision system. |
| E40 | R + M + U | Existing CLI deployment retained; new package upgrade/health/rollback coordinator uninstantiated and not exposed to UI (gap 13). |
| E41 | R + W + M | Existing plugin host APIs reused; typed compatibility capability helpers real. New compatibility service's hostMethods registry is empty, so declared secret/cloud/offload/code_intel/voice host calls not wired (gap 14). |
| E42 | M + U | Typed extension system-call contracts exist, but compatibility host call routing to Widget/Shortcut/iPhone/computer services absent (gap 14). Independent native Shortcut implementations N05 do not bind this protocol. |

### N: Native And System Surfaces

| ID | State | Source / UI disposition |
| --- | --- | --- |
| N01 | W + U | `Apple/Targets/Watch/` and `Sources/PersonaSurfaces/{StandaloneRuntime,NativeSession,SessionView,WatchRelay}.swift`: enrolled session/message/Todo/approval/recording UI and durable receipts. Watch voice parity still N24. |
| N02 | W + U | `Apple/Targets/Vision/` uses authoritative shared enrolled session and native view; actual spatial/OS execution unverified. Shared voice gap N24 still applies. |
| N03 | W + M + U | `Apple/Sources/PersonaSurfaces/CarPlayScene.swift` real templates/entry; voice calls only mode switch, no native audio consumer (gap 8). |
| N04 | W + M + U | `AssistantIntents.swift` real Ask/open/call entry; call mode acceptance not native voice audio/SiriKit ownership implementation (gap 8). |
| N05 | W + U | `Apple/Sources/PersonaSurfaces/Shortcuts.swift` and target Controls; `Tools/apple/.../ShortcutCompletionAdapter.swift` exact allowlist/correlated callback execution bound by AppleDeviceAdapter. OS/hardware acceptance U. |
| N06 | W + U | `Apple/Sources/PersonaSurfaces/LiveActivity.swift` plus Widget target and NativeRecordingDriver caller: real ActivityKit recording surface; APNs/lock-screen acceptance U. |
| N07 | W + U | `Tools/apple/.../ContactsAdapter.swift`, `Tools/android/.../ContactsAdapter.kt` host-dispatched list/create/update. `native-persona/host-runner.ts` and device-tools UI provide confirmation. No absent delete inferred. |
| N08 | W + U | EventKit/Android CalendarAdapter host-dispatched CRUD, Apple occurrenceStart/span supported. Apple search now covers title/location/notes, returns recurrence/calendar-name metadata, and preserves duration when start alone changes. |
| N09 | W + U | `Tools/apple/.../EventKitAdapter.swift` reminders list/create/update/complete/delete/location alarms real and host-dispatched, including location-trigger metadata readback in reminderJSON. |
| N10 | W + M + U | Apple HealthKit query/summary/types/source/anchor/watch/write/snapshot/workouts through `HealthExtendedAdapter.swift` real; Android Health Connect/records adapter missing (gap 18). |
| N11 | W + U | Apple `MapsAdapter.swift` current/search/routes/navigation/background tools and native extensions dispatch real; Android current location real. Always/background permission/hardware U, not M. |
| N12 | R + W + U | Existing attachment upload reused; Apple Photos/Android Photos metadata/JPEG host adapters real. Limited library permission U; video flow not covered (N25). |
| N13 | W + M + U | SystemAdapter/NotificationsAdapter host tools real, OS-specific clipboard/local notification restrictions respected. Android retained system-notification reading is missing, separately noted below. |
| N14 | W + U | Apple system call/message composer/media/HomeKit and AlarmAdapter real; Android intents alarm/call/message real. OS composition not falsely labeled automatic send/call pickup. |
| N15 | W + U | `S/device-tools/{service,bridge,store}.ts`, `S/persona-parity/native-admission.ts`, `packages/app/src/device-tools/`, `native-persona/host-runner.ts`: registration/toggles/primary selection/claims/result protocol wired. |
| N16 | R + W + U | Existing original permissions plus device-tools local exclusive confirmation/IDs/deadlines/deny/revoke and durable executor journal wired; native permissions remain separate. |
| N17 | M + U | Real Apple ScreenCaptureKit/H264 core, but no authorized WebSocket screen transport or production viewer (gap 9). Existing Electron browser screenshot is R for another scope only. |
| N18 | M + U | Real Mac CGEvent/AX code in `Apple/Sources/PersonaScreen/MacScreen.swift`, no production remote input/tool caller (gap 9). |
| N19 | M + U | Simulator bridge source exists; physical iPhone explicitly rejected though Original Rust/iphonectl source present (gap 9). Real-device prerequisites alone are not the finding. |
| N20 | M + U | Android Accessibility/safety/screenshot core and manifest real; execution/callback binding missing (gap 18). |
| N21 | R + W + U | Existing embedded browser automation retained; MV3 capture/draft binding added E23/E24. Original remote control depends on external ego; not equivalent to general Mac/phone control. |
| N22 | R + W + U | Existing recorder reused plus NativeRecordingDriver/WatchRelay actual segmented recording/pause/resume/stop/bookmark, durable transfer and server append; native bookmark dispatches `recordings.bookmark`. Management web UI explicitly not background capture; no false completion claim for all-day timeline. |
| N23 | W + M + U | Transcript/minutes/speaker/material/AI summary RPC/UI and configured providers real; native meeting AI audio conversation consumer absent with N24 (gaps 7-8). |
| N24 | R + M + U | Existing Expo voice reused. Standalone native audio stream/system communication ownership and urgent-call receiving consumer absent (gaps 7-8). |
| N25 | R + M + U | Generic file upload reused; native Photos video preparation/transcoding/progress/playback UI absent (gap 19). MP4 recording import and screen codec do not cover it. |
| N26 | R + W + U | Existing draft/read timeline sync plus Apple/Harmony SessionOutbox and native executor SQLite result journal implement message/seen/Todo/results pending/ACK/unknown handling. Unknown actions are not blindly resent. |
| N27 | W + U | DeviceToolsService/store and native executor persistence implement primary/offline write serial queue/claims/unknown reconciliation; not just Agent queue. Hardware/offline acceptance U. |
| N28 | W + U | Apple RecordingLedger/WatchRelay/NativeRecordingDriver and personal-media recordings implement segment ACK/revision/hash/deletion tombstones. Watch background transfer/live all-day acceptance U; planned full timeline not counted as original implemented behavior. |
| N29 | W + M + U | Harmony enrolled NativeSession/Journal/Index/window stages real; LiveSurface and Widget store lack production refresh/permission consumer (gap 17). HAP/OS/device acceptance U. |
| N30 | R + M + U | Existing desktop island Agent status reused; native Mac receiving-call controls/audio and recording controls not attached to island (gaps 7-8). iOS recording driver is not a Mac notch consumer. |

### V: Product UI And Sharing

| ID | State | Source / UI disposition |
| --- | --- | --- |
| V01 | M | Real isolated `personal-experience/DemoScreen.tsx` exists, but no independently reachable no-daemon product route (gap 15). |
| V02 | W + M | Avatar pack schema/cache/file RPC and PNG management preview real; animated main-chat activity/tier/independent-avatar-theme integration missing (gap 15). |
| V03 | R + W + M | Original permission/tool cards and scoped action ledger/delivery real; separate declarative preview/forms exist, not integrated Agent-output live/HTML chat cards (gap 15). |
| V04 | R + W + M | Existing Agent shares reused; new Assistant snapshots/HTTP/revoke/expiry real. New flow exposes bearer JSON, not user-openable share webpage/image export (gap 16). |
| V05 | W + M | Independent mounted review portal/password/invite/expiry/comments and owner quote/thread/resolution/supersede UI real. Reviewer quote/thread/handling-history UI incomplete (gap 17). |
| V06 | R | Existing plugin themes/appearance framework reused. Missing avatar activity rendering belongs V02, not a reason to rewrite theme/brand/style framework. |

## Tasks 1-10 Cross-Check

| Task | Implemented Source / UI | Remaining Source Work |
| --- | --- | --- |
| 1 | Durable Todos/plans/dependencies/run receipts/evidence/review/recovery and task forms. | Assistant/project admission; reminder delivery/Someday; automatic accepted-task learning. Gaps 1/5/21. |
| 2 | Existing Assistant/Agent creation/navigation and original permission effects. | Main-chat dock, task supervision/child mirrors and completion return. Gaps 1-2. |
| 3 | Multi-source Inbox/source queries, merge/split/versioned batch/Undo and explicit external operations. | AI classifier/summary, follow-up custody/source settlement, generic Channel transport binding. Gaps 3/6/20. |
| 4 | Archive ingestion core/search/catalog/forget/audit/learning APIs and management UI. | General source/archive/context wiring, archive-specific replication, map UI/acceptance trigger. Gaps 4/21. |
| 5 | Direction/goal/book/tone/page/health CRUD and deterministic office exports/UI. | Authoritative task/Agent ownership and prompt context; page watch/routine/alert execution. Gap 10. |
| 6 | Real connectors/mail/iMessage, signed package install/invocation/rollback, MV3, mesh/pools/PAKE/history APIs/UI. | Mail artifact/multi-account/watch/compose/decision; resident/native takeover/remote agy; package-node coordinator; host capability methods/catalog; automatic mesh discovery. Gaps 11-14/20/22. |
| 7 | Segments/transcription/minutes/materials/day/week/subscription/call ledgers and management UI; native iOS/Watch capture. | Receiving urgent-call/audio, native video attachment flow, Mac notch consumers. Gaps 7-8/19. |
| 8 | Enrolled tools/local confirmation/persistent receipts and real Apple/Android OS adapters. | Screen/control transport/viewer, physical iPhone, Android Accessibility/Health binding and extension system-call consumer. Gaps 9/14/18. |
| 9 | Actual standalone enrolled Watch/Vision/CarPlay/Intent/Control/Activity/Harmony sources. | Bidirectional native voice/system ownership; Harmony Widget refresh/LiveView consumer. Gaps 8/17. |
| 10 | Avatar pack APIs/preview, action ledger/original tool cards, sharing snapshot backend and review portal. | Offline demo route; main-chat cards/avatar; new share page/image; richer reviewer UI. Gaps 15-17. |

Plan checkbox state is stale relative to source. Conversely source modules and adapter flags are not proof every task is complete. There is no basis for an "all unique features and UI migrated" claim.

## Additional Narrow Parity Details

These are smaller source differences, not environment failures or reasons to ignore the functioning adapters:

- **N08:** Aligned with Original `apple/Persona/PhoneTools/CalendarTool.swift:146-177,392-405`: `Tools/apple/.../EventKitAdapter.swift` now searches title/location/notes, returns `recurring`/`calendar` metadata, and preserves event duration when start alone changes. CRUD and occurrence/span remain real.
- **N09:** Aligned with Original `RemindersTool.swift:466-480`: EventKit `reminderJSON` now returns place-trigger metadata (`title`/`latitude`/`longitude`/`radiusMeters`/`trigger`) for location alarms; write and readback are both real.
- **N13:** Original Android `PhoneNotifications.kt`/`control/PhoneControlNotificationListener.kt` provide retained notification access. New `PersonaNotificationReceiver.kt` is a local BroadcastReceiver; its adjacent `PersonaMediaListener` is an empty NotificationListenerService used for media-session permission. `SystemAdapter.kt:76-77` reads the app's own NotificationManager.activeNotifications, not a retained system feed. That specific original Android system-feed behavior is M; Apple local notification tools are W/U.
- **E16:** SMTP account authorization and ambiguous-result protection are real. They do not implement a per-message model-send decision or the product composer; see gap 22. This audit does not count configured SMTP credentials as absent source.
- **N22/N28:** NativeRecordingDriver implements 30-second capture and ACK transfer; the web page only imports audio. Do not describe the latter as native capture, or the original planned all-day timeline as an implemented missing UI. Aligned with Original `apple/PersonaWatch/WatchRecordingView.swift:176` `capture.addMark()`: `NativeSession.swift` now has a `recordingBookmark` action dispatching `recordings.bookmark`, with a native Bookmark control on the Watch and Host surfaces.

## Evidence Corrections And Limits

- `docs/persona-feature-matrix.md` is a pre-migration baseline. Its "missing" labels are no longer current for task/archive/domain cores, mail, iMessage, market/MV3, enrolled native tools, recordings, or reviewer portal. Use the mixed-state ledger above.
- `S/persona-parity/integration-evidence.md` granular capability flags correctly describe bindings, not health or platform completion. They do not prove main-chat UI, native pickup, screen transport, resident engine takeover, ordinary KB ingestion, or extension host-method consumers exist.
- `native/persona/PARITY.md`, native manifests and adapter tests are leads only. Declared targets, cast-to-optional interfaces and default-deny services are not productive transport consumers. Missing SDK/signing/device execution is U only where the actual caller exists.
- UI evidence/browser tests do not turn a disconnected component into a reachable product feature. The actual Host route's connected capability gate, task creation payload, original Agent navigation and management forms were inspected.
- Exclusions are deliberately narrow: C08 arbitrary semantic graph, D04 future hot manager protocol, E20 external MTProto runtime, E21 external personal WeChat package, E33 arbitrary remote-provider implementation. Original physical iPhone, Android Health/Accessibility, topic map, Orca bridge, resident SDK, and video preparation are present source and are not excluded.
- This audit is a source-level coverage inventory, not an exhaustive algorithm/security review of every new module or a platform acceptance report. No builds, broad tests, sends, installs or daemon restarts were performed. Only `docs/persona-coverage-audit.md` was edited; concurrent pre-existing implementation work remains untouched.
