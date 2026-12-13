# Native Persona Evidence

## Status And Boundary

Implementation in `/private/tmp/paseo-persona-parity-20261212`, 2026-12-12.

- [x] Device-tools claim executor and durable SQLite receipt journal; 12 focused tests passed, including physical database reopen.
- [x] Apple API adapters, macOS ScreenCaptureKit/AX/CGEvent, public iOS ReplayKit and app-local input source.
- [x] Apple and Android Expo module source. Android ContentProvider and AccessibilityService source.
- [x] Standalone Apple targets for phone, Watch, visionOS, CarPlay, widgets/Controls/Live Activities and ReplayKit broadcast extension.
- [x] HarmonyOS stage-mode client, fold/window lifecycle, projection widget and LiveViewKit source.
- [x] Available macOS compiler checks; exact missing SDK/toolchain and permission gaps below.
- [ ] Xcode mobile/Watch/vision/extension builds, Android AAR build and HarmonyOS HAP build.
- [ ] Real device permissions, screen capture/input, platform signing and end-to-end parent registration.

This is implemented native source, NOT a claim of complete tested Persona parity. Only `packages/app/src/native-persona/**`, `packages/app/modules/persona-device/**`, `native/persona/**` and this document were authored. Other protocol/server files in this worktree belong to parallel work and were not changed by this task.

No shared app configuration edits, commits, installation, package/SDK downloads or Paseo daemon operations. Parent registration is intentionally deferred.

## One Authority

The TypeScript executor imports the existing `packages/protocol/src/device-tools.ts` schemas. It accepts authenticated parent-delivered claims, verifies owner/device/registration revision/deadline and schema-enforced confirmation, then reserves the claim tuple BEFORE entering an OS API.

SQLite uses `synchronous=FULL`, owner/device-scoped keys, immutable receipts and retained ACK tombstones. A lost process after reservation produces `unknown`, never a replayed mutation. A lost connection redelivers the same result ID. ACKs must match owner, device, request, request revision, claim and result ID. Capability and foreground failures occur before OS execution. Parent must call `recover()` before consuming new claims and revoke/dispose the executor on logout or device replacement.

The transport is an injected `dispatch` callback on Paseo's existing authenticated session. There is no PersonaWire, Persona hub, pairing secret or second WebSocket. Native `execute` is an in-process adapter, not a public authenticated RPC endpoint; parent must validate claims and hold the confirmation authority before calling it.

Screen operations are not in the current 32-tool catalog. They remain separate native methods with parent-injected, default-deny authorization callbacks checked on each operation and capture delivery. No shared protocol names were added. The parent must revoke these callbacks on logout, stop active captures/live surfaces and clear projection stores when switching owners.

WatchConnectivity only relays read-only snapshots to the phone. Widgets persist parent-supplied projection data, never credentials or confirmations; parent must supply only safe display text. Apple projection storage requires a real signed app-group container. HarmonyOS delegates wire dispatch to the installed parent session, not another backend; parent must call SurfaceStore.clear on logout as well as PaseoSession.revoke.

## Actual API Coverage

| Source                                                                 | Implemented API                                                                                                                                                                                        | Deliberate limits                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona-device/apple/Sources/PersonaDeviceCore/ContactsAdapter.swift` | CNContactStore, CNSaveRequest, search/create/update                                                                                                                                                    | OS full/limited access remains authoritative                                                                                                                                                             |
| `EventKitAdapter.swift`                                                | EKEventStore events and reminders, CRUD, completion, occurrence/span edits, geofence reminder alarms                                                                                                   | Full-access EventKit required; recurring events require occurrenceStart                                                                                                                                  |
| `HealthAdapter.swift`                                                  | HKAnchoredObjectQuery and HKQuantitySample save                                                                                                                                                        | steps, heart_rate, weight, height, active_energy, distance, blood_oxygen; explicit unit allowlist; other types unsupported                                                                               |
| `LocationAdapter.swift`                                                | CLLocationManager single-location request, permission and timeout                                                                                                                                      | No background tracking                                                                                                                                                                                   |
| `PhotosAdapter.swift`                                                  | PHAsset/PHImageManager, local JPEG resize                                                                                                                                                              | Limited library honored; no automatic iCloud download; base64url IDs satisfy wire identifier rules                                                                                                       |
| `NotificationsAdapter.swift`                                           | UNUserNotificationCenter pending/delivered/schedule/cancel                                                                                                                                             | This app only, not other apps' notifications                                                                                                                                                             |
| `SystemAdapter.swift` / `MessageComposer.swift`                        | NSPasteboard/UIPasteboard, URL handoff, dialer, MessageUI, Shortcuts URL handoff, MPMusicPlayerController                                                                                              | Handoff is not call connection, message delivery or shortcut completion; music means Music player, not arbitrary apps                                                                                    |
| `HomeAdapter.swift`                                                    | HMHomeManager discovery, exact characteristic write                                                                                                                                                    | HomeKit entitlement and OS authorization; ambiguous matches rejected                                                                                                                                     |
| `native/persona/apple/Sources/PersonaScreen`                           | macOS SCScreenshotManager, AXUIElement tree/text, CGEvent clicks/keys; iOS RPScreenRecorder and focused app-local UIKeyInput                                                                           | TCC and parent grant required; secure AX/input text excluded; no private/global iOS touch injection                                                                                                      |
| `Targets/Broadcast/SampleHandler.swift`                                | RPBroadcastSampleHandler                                                                                                                                                                               | Parent must bootstrap callbacks inside extension process; absent/revoked registration finishes with an error                                                                                             |
| `persona-device/android/src/main/java/sh/paseo/persona`                | ContactsContract transactional writes, CalendarContract events, MediaStore resize, LocationManager, ClipboardManager, NotificationManager/AlarmManager, dial/message/alarm Intent, MediaSessionManager | Calendar recurring edits unsupported before mutation; merged contact writes ambiguous; notifications app-only/inexact/no reboot recovery; Intent and media dispatch are not confirmed downstream effects |
| `PersonaAccessibilityService.kt`                                       | Bounded/redacted node tree, focused ACTION_SET_TEXT, whitelisted global actions, dispatchGesture, takeScreenshot                                                                                       | User must enable service and parent authorize; secure windows cannot be captured; no automatic Settings grant                                                                                            |

The web adapter exposes no native capabilities. Missing Expo linkage yields `unavailable`, never synthetic success.

### Unsupported Platform Cases

- Apple `system.alarm`: no public dated system-alarm API is implemented. It is not advertised.
- macOS `system.compose_message` and global media control: no private Messages scripting or private media APIs.
- iOS global/cross-app touch and keyboard injection: explicitly `unsupported`. ReplayKit app capture is distinct from user-selected broadcast capture.
- Android reminders, health, HomeKit-equivalent control and Shortcuts are not advertised; calling them returns `unsupported`. No Health Connect dependency or provider is fabricated.
- Android recurring calendar update/delete requires a future exception/split planner. Supplying an occurrence does not silently modify an entire series.
- Android merged contacts require a single raw account target; ambiguity stops the write.
- HarmonyOS source implements client/surfaces, not another device-tools executor or full PhoneTools provider suite.

## Surface Targets

`native/persona/apple/project.yml` is a standalone XcodeGen project specification. It does not modify Paseo's shared Expo, Xcode or Android application files.

- `PaseoPhone`: SwiftUI host; embeds Watch, widget/Control/Live Activity and broadcast extensions. Host reports unregistered parent session, rather than showing fabricated conversation state.
- `PaseoWatch`: WatchConnectivity snapshot client; no phone framework dependency in PersonaSurfaces.
- `PaseoVision`: SwiftUI main and detached session windows. Phone-only controls are not advertised as visionOS capabilities.
- `PaseoCarPlay`: CPTemplateApplicationSceneDelegate and CPListTemplate snapshot view. Apple-approved CarPlay communication entitlement/category review is still required; source does not establish approval or template acceptance.
- `OpenPaseoAssistantIntent` / `PaseoShortcuts`: Siri/Shortcuts/Action Button entry and AppIntentsPackage metadata. Opening the app never confirms a device write.
- `PaseoWidgets`: stale-aware WidgetKit projection, iOS 18 ControlWidget, ActivityKit/Dynamic Island layout.
- `PaseoBroadcast`: public ReplayKit extension with default-deny, per-sample callback checks.

HarmonyOS under `native/persona/harmony` has AppScope/module/Hvigor manifests, UIAbility, FoldWindows display/window listeners with teardown, a detached subwindow, FormExtensionAbility projection and LiveViewKit start/update/stop. Parent registration is missing by design. LiveViewKit uses the actual platform service and propagates signing/service errors; it is not an emulated live view.

## Verification

Run from the isolated worktree root:

```sh
node_modules/.bin/vitest run packages/app/src/native-persona --bail=1
node_modules/.bin/tsc -p packages/app/src/native-persona/tsconfig.json
node --test native/persona/manifests.test.mjs
npm run lint -- packages/app/src/native-persona packages/app/modules/persona-device/index.ts
swift run --package-path packages/app/modules/persona-device --scratch-path native/persona/.build/device --jobs 2 persona-device-check
swift build --package-path native/persona/apple --scratch-path native/persona/.build/apple --jobs 2
swift run --package-path native/persona/apple --scratch-path native/persona/.build/apple --jobs 2 persona-screen-check
```

Observed: 12/12 Vitest tests, 5/5 manifest/license tests, scoped TypeScript check and scoped lint passed. Android XML manifests/resources parsed with xmllint. Native check executable passed unsupported-tool, rejected file URL, real OS system.info and capability uniqueness checks. Screen executable passed default-deny, grant, revocation and unregistered-surface checks. macOS Swift modules compiled. These checks did not grant TCC, send messages, alter contacts/calendar/health, operate accessories or inject real screen input. Manifest checks are not substitute platform builds.

Swift XCTest is not available in this Command Line Tools installation (`no such module 'XCTest'`); SwiftPM XCTest suites are NOT reported as passed. The non-XCTest check executables above are the available native verification.

### Builds Requiring Other Toolchains

```sh
# Full Xcode + XcodeGen, inside native/persona/apple:
xcodegen generate --spec project.yml
xcodebuild -project PaseoPersona.xcodeproj -scheme PaseoPhone -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project PaseoPersona.xcodeproj -scheme PaseoWatch -destination 'generic/platform=watchOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project PaseoPersona.xcodeproj -scheme PaseoVision -destination 'generic/platform=visionOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project PaseoPersona.xcodeproj -scheme PaseoCarPlay -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

# Gradle 8.14.3 + JDK 17 + Android SDK 35, from worktree root:
gradle --no-daemon -p native/persona/android :device:assembleDebug

# HarmonyOS SDK 26 and its bundled Hvigor, inside native/persona/harmony:
hvigorw --mode module -p product=default -p module=entry@default assembleHap --no-daemon
```

This machine has macOS 26 / Swift 6.3.2 / macOS Command Line Tools SDK only. XcodeGen, full Xcode, iOS/watchOS/visionOS SDKs and HarmonyOS `hvigorw`/`ohpm` are absent. Apple mobile/extension and HarmonyOS sources are therefore uncompiled.

Actual Android attempt used the cached Gradle executable with `--offline --no-daemon --console=plain -p native/persona/android :device:assembleDebug`. It failed resolving `com.android.library:8.10.1` before Kotlin compilation. `ANDROID_HOME=/opt/homebrew/share/android-commandlinetools` contains cmdline-tools only, not SDK platforms. No AAR, Kotlin compile or Android emulator pass is claimed. Android Expo glue is included only when the parent provides the existing `:expo-modules-core` project; standalone AAR excludes that glue.

### OS And Entitlement Gaps

macOS: Screen Recording and Accessibility grants must be granted by the user to the final signed host. Contacts/calendar/reminders/photo/location usage strings and OS prompts need a real host. No automated TCC bypass.

iOS: full-access EventKit descriptions, Contacts/Photos/Location descriptions, HealthKit read/write descriptions and HealthKit entitlement, HomeKit description/entitlement, Music description, notification consent, signed app group and extension provisioning. Simulator builds do not prove HealthKit/HomeKit hardware behavior, calls, messages or broadcast capture.

Watch/visionOS: actual supported OS frameworks, companion pairing/reachability and physical-device testing remain. CarPlay requires Apple's approval. Controls require iOS 18; ActivityKit requires enabled Live Activities and a real app bundle.

Android: parent must implement runtime permission UX and foreground lifecycle; user must manually enable Accessibility and notification-listener access. Store policy review is required for Accessibility usage. Android 14 partial photo access is honored. Notifications are inexact and pending alarms do not survive reboot in this implementation.

HarmonyOS: SDK 26/DevEco toolchain, signing profile, LiveView service entitlement/enablement and icon-format acceptance require real compiler/device verification. Fold/split/floating window availability depends on device. Widgets are local snapshots only.

## Reference And License

Adapted API patterns were inspected in the local Persona snapshot, not inferred from README claims:

- `persona/apple/Persona/PhoneTools`: ContactsTool, CalendarTool, RemindersTool, HealthTool, LocationTool, PhotosTool and system tools.
- `persona/apple/PersonaLink/Sources/PersonaScreen`: ScreenCaptureKit and accessibility/input adapters.
- `persona/apple/Modules/Voice/CarPlay` and `persona/apple/LiveActivity`: native surface/lifecycle patterns.
- `persona/android/platform/phonetools/src/main/kotlin/persona/platform/phonetools`: ContactsTool, CalendarWritePlan, PhotosTool, AndroidPhoneTools and permission/outbox patterns. Persona's provider schemas and confirmation authority were not copied.
- `persona/harmony/entry/src/main/ets`: NativeEnvironment, NativeLiveView, EntryAbility and PersonaFormAbility. The bundled LiveView rawfile PNG is retained for the actual native icon resource. Persona HubTransport was deliberately not reused.

Persona MIT notice (copyright 2026 nwverse) is preserved in `native/persona/LICENSE.persona`, the local Expo module's `LICENSE.persona` and Android `META-INF/LICENSE.persona`; CocoaPods points to the retained license. Existing Paseo licensing is unchanged.
