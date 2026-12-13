# Native Target Parity

Scope: native/persona only. Existing Paseo transport owns authentication,
wire contracts, operation receipts and server authority. Standalone targets
now bind concrete clients to the original hello/session envelope; no second hub.

## Work

- [x] Durable owner/session-keyed message, seen and todo outboxes; correlated
      answers, restoration, recording segment files and exact revision ACK tombstones.
- [x] Watch independent client, interaction and background recording transfer;
      visionOS keyed windows; CarPlay selection/voice; Siri Ask/Call; ActivityKit and
      Control actions; allowlisted correlated Shortcuts target integration.
- [x] Desktop frame protocol/VideoToolbox ScreenCaptureSource and authorized
      Mac-side iPhone bridge; Harmony session restoration and action outboxes.
- [x] Urgent-call signal queue consumers on Apple, Harmony and the app native
      runner: ring / answer / decline / hang-up / timeout over `calls.signals`
      and `calls.respond`, with correlated voice-ready only after real audio.
- [x] Bidirectional native voice: a real AVAudioEngine microphone/playback
      engine plus a frame-transport port; unavailable frame channels report
      `unsupported` instead of pretending the conversation connected.
- [x] Screen/control production caller (`MacScreenSession`) and an
      `AVSampleBufferDisplayLayer` remote-screen viewer; `PaseoWebSocketSession`
      conforms `PaseoNativeScreenTransport` and authorizes screen operations.
- [x] Native video attachment preparation: Photos selection, upload-cap-aware
      H.264 1080p/720p/540p ladder with export progress, and video-card playback.
- [x] Available package build, meaningful file/reopen/replay/expiry checks,
      target syntax/manifests; real-device and missing-toolchain limits.

Uncertain dispatched actions are not automatically replayed. Exact ACKs may
resolve uncertainty, and tombstones prevent local ID reuse. Recording files are
deleted only after a matching durable ACK, or an explicit expired/lost tombstone.
Parent transports must supply their existing idempotency and receipt semantics;
this client cannot create server exactly-once guarantees.

## Native Implementation

Apple targets now render `NativeSessionView` with session selection, messages,
answers, message/seen/todo writes and voice start/end. `NativeSessionClient`
persists owner/server/session restoration, actions and exact receipts. A
cross-action ACK is rejected even when it matches another valid queued action.
Private JSON journals use file locks, atomic replacement, fsync and private
permissions. Corrupt journals fail closed. Dispatched actions recover as unknown,
not pending; expired and acknowledged action IDs remain reserved.

- Watch uses an independently installed `PaseoNativeSession`, not phone RPCs,
  for session interaction. `WatchRelay.shared` is a separate companion channel
  for session-keyed background summaries and AAC files, with a background wake
  delegate. Summaries restore from private storage and stale copies are labelled.
  Audio is segmented every 30 seconds; pause seals a segment and resume creates
  another. Capture drafts survive restart. Transfer completion does not unlink
  audio: an exact segment/key/hash/index/revision ACK must be durably recorded.
  Expiry persists a tombstone before deletion. Phone import uses the parent's
  recording capability, not a native replacement upload service.
- visionOS uses `WindowGroup(for: SessionKey.self)` and `openWindow(value:)`.
  Windows have distinct owner/server/session identities and system restoration;
  the main selection also persists. Opening a window grants no permissions.
- CarPlay lists selectable sessions, shows their summaries and has voice
  start/end and seen actions. Selecting a row completes its CarPlay handler,
  errors use an alert, and disconnect requests voice termination.
- Siri provides Ask with a question parameter and a correlated spoken answer,
  bounded to 24 seconds, plus foreground Call. Timeout reports that the answer
  is still pending. These are AppIntents, not a claim of system telephony.
  Optional legacy SiriKit/CallKit extensions were not added.
- ActivityKit recording UI has session-keyed Pause/Stop intents that call the
  recording driver. The iOS 18 Control invokes the actual foreground Record
  intent. Phone UI also exposes record/pause/resume/stop and explicit transfer
  retry. Extensions without a registered authorized app driver fail unavailable.
- Shortcuts target integration requires an explicit parent-provided name
  allowlist. The foreground UI launches URL-encoded `shortcuts://x-callback-url`
  requests. Durable random request IDs correlate success/error/cancel callbacks;
  owner changes, stale callbacks and replay are rejected. Callback output is
  informational, not proof of caller identity or authorization for another write.
  No edits were made to the other owner's `SystemAdapter`.
- Desktop includes a buildable `persona-desktop` executable and Xcode target.
  `ScreenCaptureSource` uses real SCStream capture and VideoToolbox H264 encoding,
  bounded encoder work, format/keyframe packets, heartbeat and stale-generation
  protection. The media bytes follow Persona's version-1 length/type framing and
  are enqueued into the parent's existing bounded media channel, never a socket
  owned by this package. Permission loss stops capture. This is the static H264
  path, not Persona's full HEVC/adaptive-tier/refinement feature set.
- `MacPhoneBridge` captures existing authorized Mac windows for viewing on a
  phone. Simulator mode only accepts `com.apple.iphonesimulator`; it is explicitly
  not a physical iPhone. Bridge permission remains required during video capture.
  Physical-iPhone input and private virtual-display creation return unsupported.
- Harmony renders sessions/messages with selection restoration, offline cache
  labels and message/seen/todo actions. App-private preferences flush before
  dispatch. Shared journal instances serialize writes across windows/clients;
  every write re-reads the journal to prevent stale-state overwrites. Unknown
  actions are not auto-replayed. Foreground lifecycle attempts a safe flush.
  Device-tools envelopes still use the unchanged parent dispatch API.

## Urgent Calls, Voice, Screen And Video

`PaseoWebSocketSession` now conforms `PaseoNativeCallTransport`,
`PaseoNativeScreenTransport` and `PaseoNativeVoiceTransport`. It merges
`personal-tasks` and `native-host` capabilities during admission, grants
`screen.capture` / `screen.input` / `screen.phoneBridge` under `daemon.manage`,
and polls/answers the queued call signals through the existing persona RPC
(`calls.signals` / `calls.respond`). A signal is a real host queue entry, never
a `system.call` URL.

`NativeCallCenter` (Apple) and the parallel `NativeCallConsumer` / Harmony
`NativeCallCenter` consume the queue: ring, answer, decline, hang-up and a
deterministic ring timeout, plus correlated `voice.ready` only after a native
audio engine actually starts. The system communication surface is a `CallSystem`
port: `LCKNativeCallSystem` owns it on a real iPhone through
LiveCommunicationKit (`#if os(iOS) && canImport(LiveCommunicationKit)`), and an
`UnavailableCallSystem` reports `unsupported` everywhere else (in-app ring only).

`VoiceAudioEngine` opens a real 16 kHz mono PCM16 microphone and speaker path
through AVAudioEngine. `NativeVoiceSession` binds it to a
`PaseoNativeVoiceTransport`; without a bound frame channel `supportsFrames` is
false and `start` returns `unsupported`, so voice-ready is never fabricated.
The `set_voice_mode` mode switch remains the wire contract; local audio is a
separate capability exactly as the recording driver is.

`MacScreenSession` is the production caller of `ScreenCaptureKit`/
`VideoToolbox`, the Mac CGEvent/AX input methods and the phone bridge, each
re-checked at commit. `ScreenVideoDecoder` decodes the framed H264 packets into
an `AVSampleBufferDisplayLayer` for a real remote-screen viewer. Physical iPhone
input and private virtual displays remain explicitly rejected in
`MacPhoneBridge`; the original physical bridge is the Rust source at
`persona/native/iphone-bridge`, not reproduced here.

`VideoPrep` implements the upload-cap-aware H.264 preset ladder (1080p / 720p /
540p) with export progress; `VideoAttachView` selects from Photos and prepares a
local copy; `VideoCardView` and `SessionView` play the prepared card. Screen
H264 frames are never presented as attachments.

## Parent Integration

The source gap is closed inside this directory. `StandaloneRuntime` installs
`PaseoWebSocketSession` on Apple and `EnrolledTransport` on Harmony. Both use
the existing hello, explicit `server_info.permissions`, pinned `serverId`,
owned event subscriptions and correlated Persona RPC operation tables. Agent
directory, canonical timeline, send, seen, approval and voice-control requests
retain their original contracts. Owner IDs are local enrollment labels, never
sent as server-side mutation authority. The daemon remains authoritative.

Apple settings persist only validated enrollment metadata. Secrets use
device-only Keychain; Harmony secrets use OS Asset Store with the full profile
identity bound inside the secure value. There is no default host, account,
session, credential or successful offline network action. Profile namespaces
include enrollment/server/endpoint/client identity, not just owner. Explicit
disconnect revokes surfaces and suspends automatic reconnect. Host selection
and foreground entries reconnect safely; unknown dispatched actions do not
auto-replay. Server permission revocation is persisted; replies from previous
socket generations or retired request IDs cannot acknowledge new work.

Host/Mac/Watch targets expose enrollment settings and actual runtime startup.
Cold Siri/LiveActivity intents prepare the selected runtime; target packages
include `PersonaSurfaceIntents`. CarPlay prepares before listing. Vision keyed
windows restore through the same selected profile. Shortcuts handlers use a
persisted, explicitly edited name allowlist, empty by default. Watch recording
imports prefer its independent daemon socket, retaining companion relay support.
Recording creation retries preserve `startedAt`, append offsets use measured
AAC duration, and pending uploads drain before pause/stop control. Original
recording revision/hash/byte receipts gate durable local tombstones and deletion.

The optional parent extension points below remain available for integrations:

1. Apple: install the existing transport adapter with
   `SurfaceSession.install(_:directory:)` using app-private application support.
   It must implement `PaseoNativeSession` with existing operation authorization,
   session APIs, idempotency, correlated answers and validated receipts.
2. Phone recording import: optionally conform the same adapter to
   `PaseoNativeRecordingTransfer`. Return a matching ACK only after durable import.
   Duplicate incoming file tuples must be resolved through existing receipts.
3. Desktop media: optionally implement `PaseoNativeScreenTransport` with a bounded
   enqueue into the existing authorized channel. Backpressure throws and stops
   capture; no unbounded async media queue is created here.
4. Shortcuts: install `SurfaceSession.shortcuts` with a `ShortcutCoordinator`,
   explicit allowlist and a current per-session authorization closure. Do not
   treat callback URLs as permission to invoke device tools.
5. Harmony: `EntryAbility` binds `StandaloneRuntime`, which installs
   `ParentSession.nativeClient` and profile-scoped preference journals. External
   device-tool execution remains unsupported without its existing parent adapter.
6. Revoke on logout/rebinding. Outboxes and recording journals remain private
   and owner-separated; widget projections and in-memory companion state clear.
7. Urgent calls: attach `NativeCallCenter` to the transport after connect and
   detach on disconnect. It polls `calls.signals` and answers `calls.respond`
   through the existing persona RPC; `system.call` is never used to pick up.
8. Voice and screen: install `SurfaceSession.voiceSession` and
   `SurfaceSession.screenEnqueue` once the parent binds a frame channel. Until
   then `NativeVoiceSession.start` reports `unsupported` and screen enqueue
   throws; neither fabricates a connected conversation or transferred frame.

## Reference Evidence

Reference snapshot: `/Users/bytedance/paseo/persona`, MIT notice retained unchanged
at `native/persona/LICENSE.persona`.

- `apple/PersonaWatch/PersonaWatchApp.swift`, `apple/Shared/WatchSync.swift`,
  `apple/Shared/Recording/WatchRecordingTransfer.swift`: independent watch UI,
  companion snapshots and exact file ACK before deletion.
- `apple/Vision/App/VisionScenes.swift`: session-keyed windows/restoration.
- `apple/Modules/Voice/CarPlay/CarPlayVoiceSession.swift`: selected voice sessions.
- `apple/Persona/Intents/AskPersonaIntent.swift`, `CallPersonaIntent.swift`:
  question/spoken answer, bounded wait and foreground call.
- `apple/Persona/PhoneTools/ShortcutsTool.swift`: explicit allowlist and callback
  correlation, foreground execution.
- `apple/PersonaLink/Sources/PersonaScreen/ScreenCaptureSource.swift` and
  `apple/Packages/PersonaScreenCore/Sources/PersonaScreenCore/ScreenVideoWire.swift`
  and `ScreenVideoMessages.swift`: SCStream/VideoToolbox and media framing.
- `apple/PersonaLink/Input/Sources/PersonaInput/PhoneScreenSession.swift` and
  `PhoneScreenDisplay.swift`: the reference Phone Screen creates a portrait Mac
  virtual display through `CGVirtualDisplayBridge` and restores moved windows.
  It is not direct iPhone control. This target does not import that private API.
- `harmony/entry/src/main/ets/core/OfflineOutboxQueue.ts`: unknown is not retryable.
- `apple/Persona/Calls/CallSystem.swift`, `UrgentCallCenter.swift`,
  `CallMachine.swift`, `UrgentCallVoice.swift`: LiveCommunicationKit system
  ownership, ring/answer/hang-up/timeout and the call's speech/listen turns.
- `apple/Persona/Voice/VoiceAudio.swift`: microphone/playback PCM16 engine and
  the system-owned audio session (`SystemCallAudio`).
- `apple/Persona/Views/Chat/VideoAttach.swift`, `VideoCards.swift`,
  `VideoFileView.swift`: upload-cap-aware H.264 presets, progress and card playback.
- `native/iphone-bridge/src/{main,device,ops,run}.rs`: the original physical
  iPhone RemotePairing bridge. This target keeps physical input unsupported and
  points to this source for the migration, rather than importing private APIs.

## Verification

Commands run inside `/private/tmp/paseo-persona-parity-20261212`:

- `swift build --package-path native/persona/apple --scratch-path native/persona/.build/apple --jobs 2`:
  macOS libraries, desktop executable and both check executables build.
- `native/persona/.build/apple/debug/persona-session-check`: physical file reopen,
  message/seen/todo actions, correct/incorrect/cross-action ACK, uncertainty,
  tombstones, expiry, owner/revocation, answer correlation/deadline, recording
  segment files/revisions and Shortcuts allowlist/callback/reopen/replay pass.
- `native/persona/.build/apple/debug/persona-screen-check`: exact reference frame
  fixture and parameter-set bytes, fragmented/coalesced packets, bounds,
  malformed frames, fail-closed parser, unsupported bridge operations,
  simulator distinction and revocation pass. No capture permission was requested.
- `node --test native/persona/manifests.test.mjs native/persona/harmony/session.test.mjs`:
  13 tests pass, including actual file fsync/reopen, parallel clients, no duplicate
  dispatch, disk-write failure before network effect, restoration, expiry and
  manifest/dependency/entitlement/license checks.
- TypeScript strict no-emit check for `client/NativeSession.ts` passes.
- Standalone binding verification additionally runs `swift build`,
  `swift run persona-transport-check`, and all three native executable checks.
  The transport executable covers eight admission/state/runtime scenarios,
  including a generated real AAC file (no microphone access), recording replay,
  exact receipts, cancellation, disconnect, revocation, host switching and
  request-ID retirement. Fixture input uses original `WSInboundMessageSchema`
  and `PersonalMediaRequests` from the current repository, imported read-only.
- `node --test native/persona/manifests.test.mjs native/persona/harmony/session.test.mjs native/persona/harmony/transport.test.mjs`:
  16 checks pass. Harmony transport tests use real local WebSockets and file
  reopen, including original Agent message/todo/seen/approval, rejected admission,
  revoked permissions, stale replies, disconnect, reconnect and profile isolation.
  Strict no-emit checks cover both native state and concrete transport TypeScript.
- `node --test native/persona/harmony/call.test.mjs`: 3 checks pass covering the
  Harmony urgent-call center (ring/answer/voice-ready/end/timeout) and the
  cap-aware video ladder.
- In `packages/app`: `npx tsc --noEmit -p src/native-persona/tsconfig.json` passes
  and now includes `call-consumer.ts`, `screen-transport.ts` and
  `video-attach-prep.ts`; `npx vitest run src/native-persona/call-consumer.test.ts`
  passes 4 checks (ring/answer/voice-ready/end, timeout never voice-ready, video
  prep ladder and step model).
- Scoped repository `npm run lint --` for native TS/JS passes; scoped formatting
  uses `npm run format:files --` and `npm run format:check:files --`.
- `swiftc -frontend -parse` with iOS 18, watchOS 10 and visionOS 2 target triples
  passes. These are SYNTAX checks with the installed macOS sysroot, not mobile
  SDK typechecking, linking or simulator execution.
- `swift test --package-path native/persona/apple --scratch-path native/persona/.build/apple --jobs 2`:
  blocked at `AuthorityTests.swift:1` with `no such module 'XCTest'`. It is not
  counted as a passing test run; both native executable check suites ran instead.

## Residual Limits

Only CommandLineTools/macOS SDK is installed. `xcodebuild -version` fails because
the active developer directory is not full Xcode. iOS/watchOS/visionOS SDK builds,
signed capabilities, Apple Watch background delivery/recording, Siri spoken
dialog, CarPlay voice, ActivityKit/Controls actions, Shortcuts app callbacks,
visionOS restoration and real capture/encoder latency still need device testing.
The CommandLineTools environment also lacks XCTest; executable checks provide
the available native state/transport verification instead.

No Harmony `hvigorw`/SDK is available. Pure TypeScript state and JSON manifests
are verified, but ArkTS SDK compilation, preference persistence on a device,
folded/detached windows and ability restoration still need DevEco/device testing.

No physical-iPhone automation or private virtual-display parity is claimed.
Keychain/Asset Store on-device behavior, mobile target package discovery and
actual platform lifecycle execution remain unverified without their SDKs and
devices. Test credential injection is limited to the local runtime fixture;
production defaults to Keychain. See `PARENT_MEDIA.md` for unchanged desktop
notch ownership, screen-channel limits and voice-control versus audio streaming.

Explicit `unsupported` (not source gaps): physical iPhone input and private
virtual displays (`MacPhoneBridge`), the system communication surface on any
non-iPhone target and in the simulator (`UnavailableCallSystem`), and the native
voice frame channel until the parent binds one (`supportsFrames == false`, so
`voice.ready` is never fabricated). The LiveCommunicationKit and voice-capture
code compiles only under the iOS/macOS branches available to the installed
macOS SDK; the iOS-only branch is syntax-checked (`swiftc -frontend -parse`),
not SDK-typechecked, so its device API conformance is U, not M.
No commits, installs, daemon restarts, shared configs or `packages/app/modules`
edits were performed. Existing other-owner worktree changes were preserved.
