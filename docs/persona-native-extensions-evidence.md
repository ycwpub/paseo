# Native Tool Extensions Evidence

Date: 2026-12-12. Workspace: `/private/tmp/paseo-persona-parity-20261212`.
Scope: four NEW files in `packages/app/modules/persona-device/apple/Sources/PersonaDeviceCore/`,
NEW `apple/extension-contract-tests/{main.swift,run.sh}`, and this NEW document.
Existing native adapters, the safety agent's files, shared protocol/backend registries,
package manifests, entitlements, and app configuration were not edited.

## Implemented Source

- [x] Inspect Persona's actual HealthTool, HealthRecords, HealthCatalog,
      HealthSampleJSON, MapsTool, BackgroundLocation, AlarmsTool, and ShortcutsTool.
- [x] Add public API adapters with `canImport`, OS and runtime availability gates.
- [x] Add a source-level extension registration facade, without altering the parent.
- [x] Build the existing macOS Swift module and run standalone execution contracts.
- [ ] Parent integration, signed iOS build, permission prompts and physical-device tests.

Persona reference root: `/Users/bytedance/paseo/persona/apple/Persona/PhoneTools`.
Patterns are reimplemented using Paseo's `ExecutionContext` and `NativeFailure`, not
PersonaWire, Persona's hub or a second transport. Existing `LICENSE.persona` applies.

| New Source                        | Real APIs And Behavior                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HealthExtendedAdapter.swift`     | Public quantity/category identifiers, HKAnchoredObjectQuery with additions/deletions and real opaque anchors, HKSourceQuery, bounded HKSampleQuery device discovery, HKStatisticsCollectionQuery daily sums or average/min/max, HKActivitySummaryQuery, HKWorkout details/events, single approved quantity or sleep writes, HKObserverQuery with background delivery and protected local snapshots. |
| `MapsAdapter.swift`               | MKLocalSearch nearby POIs, MKDirections routes with bounded geometry, transit calculateETA without invented geometry, foreground Maps handoff, opt-in iOS Always CLServiceSession/significant changes and background one-shot fixes. No location trail is stored or transmitted.                                                                                                                    |
| `AlarmAdapter.swift`              | iOS 26+ AlarmManager authorization, app-owned list, fixed/weekly alarm scheduling, timer scheduling, cancel, pause and resume. Returned alarm state comes from AlarmKit, not a guessed state. Clock app alarms are not accessible.                                                                                                                                                                  |
| `ShortcutCompletionAdapter.swift` | Exact-name owner-local allowlist, foreground public Shortcuts x-callback-url launch, random per-run token, strict callback scheme/host/path, duplicate token/replay rejection, original lease recheck and 90-second unknown-completion deadline.                                                                                                                                                    |

Every public executor requires a current parent execution lease. Sensitive mutations
recheck after OS authorization, immediately before submission. Health queries stop on
lease expiry/cancellation; observer completion handlers are always called. Background
observers stop and disable delivery when their lease expires. Permission status remains
OS-authoritative; HealthKit does not disclose read authorization. Empty data is not
evidence of denied or granted access.

`NativeToolExtensions.execute` returns the existing JSON receipt envelope. Its effect
marker makes errors or lease loss after an OS action was submitted `status: unknown`,
never a retryable assertion that nothing happened. For Shortcuts, `outcome: success`,
`cancel`, or `error` comes only from a correlated callback; `status: succeeded` means
the adapter produced that outcome, not that a cancelled shortcut succeeded. Timeout
is `completion_unknown` with an unknown receipt. No callback means no completion.
Callbacks are OS URL-protocol evidence, not cryptographic proof of which app sent them.
The parent must never automatically retry an unknown external mutation.

Maps `mapsOpened` means handoff accepted, not navigation started or destination reached.
Shortcuts allowlist entries are user authorization, not proof a shortcut is installed.
On macOS or an SDK without AlarmKit, alarm capabilities are empty and execution fails.

## Extension Contract

All timestamps below are finite epoch milliseconds, except alarm `time`.
Objects are closed: extra keys, Boolean-as-number, bad coordinates, fractional bounded
integers and invalid type names fail. Capability presence does not bypass OS permissions.

| Tools                                                                                             | Arguments                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `health.types`                                                                                    | Optional `kind`: quantity, category, workout, activity_summary. Unsupported public identifiers are explicitly marked unsupported. No private enumeration API.                                                    |
| `health.request_access`                                                                           | `types`: 1-20 catalog names/public identifiers. Read-only authorization request; never claims read permission was granted.                                                                                       |
| `health.samples`                                                                                  | `type`, `start`, `end`, optional `limit` 1-200, `anchor`, quantity-only `unit`. Activity summaries take only type/start/end.                                                                                     |
| `health.sources`                                                                                  | `type`, `start`, `end`. Sources plus devices/revisions sampled from at most 200 recent records, with completeness disclosure.                                                                                    |
| `health.summary`                                                                                  | Optional `metrics` 1-20, `days` 1-90. Defaults steps/7. Local calendar day boundaries, current day partial. Overlapping asleep samples are unioned rather than double-counted.                                   |
| `health.workouts` / `health.workout_detail`                                                       | Recent: start/end, optional limit/anchor. Detail: id/start/end. Type/source/device/metadata, activity code, duration, energy, distance and bounded events.                                                       |
| `health.write_sample`                                                                             | metric: steps, distance, active_energy, weight, sleep; start, optional end, value for quantities. One sample only, safe amount bounds, past interval at most 24 hours, point weight, no bulk import or deletion. |
| `health.watch` / `health.unwatch`                                                                 | types: 1-20 sample types; requires opt-in snapshot cache for watch. Activity summaries are not sample observers. Lease-bound hourly background requests are not a delivery guarantee.                            |
| `maps.search`                                                                                     | query; optional latitude/longitude together, radius_meters 100-50000, limit 1-20. Uses current fix only if no center supplied. Opening hours are unavailable.                                                    |
| `maps.route`                                                                                      | latitude/longitude; optional name, driving/walking/transit mode, from_latitude/from_longitude together.                                                                                                          |
| `maps.navigate`                                                                                   | latitude/longitude; optional name/mode. Foreground handoff, separate from route calculation.                                                                                                                     |
| `location.request_always`, `location.background.start/stop/status`, `location.current_background` | Empty arguments; iOS only. Explicit permission request is foreground-only; background operations require actual Always permission. Significant changes are wake signals, not a stored trail.                     |
| `alarms.list`                                                                                     | Empty arguments. Only this app's AlarmKit alarms.                                                                                                                                                                |
| `alarms.create` / `alarms.timer`                                                                  | Alarm: time HH:mm or future ISO 8601 with timezone, optional repeat weekdays mon-sun and label. Timer: integer seconds 1-86400, optional label.                                                                  |
| `alarms.cancel/pause/resume`                                                                      | App-owned UUID id. All mutations require parent confirmation, even if Persona used weaker confirmation for pause/resume.                                                                                         |
| `shortcuts.list/allow/forget/run`                                                                 | List: empty. Allow: name, optional purpose. Forget: name. Run: name, optional text input at most 64000 bytes. Matching is exact, not case-folded.                                                                |

The quantity/category catalog includes the public identifier lists inspected in Persona,
with OS support determined by HealthKit's nullable constructors. Other Persona kinds
(clinical records, ECG voltage series, audiograms, correlations, state-of-mind and workout
route series) are not advertised as implemented. This is not a claim of all HealthKit parity.
Workout detail is restricted to metadata/events, not a route-series or heart-rate stream.

## Snapshots And Revocation

Construct `HealthSnapshotCache(directory:)` only after the user opts into locked-device
health snapshots. The directory must be dedicated to one owner and this cache. Files
are atomic JSON, SHA-256-keyed, excluded from backup, directory mode 0700/file mode 0600,
at most 32 files of 4 MiB each. On iOS, protection is
`completeUntilFirstUserAuthentication`: explicitly weaker than complete protection so
the latest approved snapshot can be read after locking. Before first unlock it remains
unavailable. Do not silently enable this tradeoff or log snapshot contents.

Normal reads retain exact-query snapshots. Watches retain at most 2000 recent samples
over seven days. Locked reads can return a matching exact snapshot or filter the watched
window. Results identify `source: snapshot`, `asOf`, `stale`, and requested-range coverage.
Watched fallback has no live anchor or deleted-ID feed; those fields are null, not fabricated.
Unknown/explicit-unit anchored requests without an exact snapshot fail `device_locked`.
Summary snapshots are warmed by actual summary calls, not reconstructed from incomplete
watch samples. Unsupported ranges do not silently become live/complete data.

Unwatch clears cached health data. Generation fences reject late refreshes after clear
or stop. On logout, source disable, health permission change, or account switch, parent
must revoke all leases FIRST, then `try await extensions.reset()`, wait for cleanup and
discard this owner instance. Permissions are not continuously inferable from HealthKit;
the parent must handle its own user-facing revoke/disable controls. Shortcuts callbacks
are invalidated by forget/reset. Reset does not cancel an OS shortcut already running,
and does not cancel scheduled AlarmKit alarms; alarm cancellation needs a separate
explicit approved operation.

## Parent Patch Required

No adapter is wired into the existing registry by this task. SwiftPM already globs the
source directory, so the module builds without a manifest change. The parent should
construct one MainActor instance per authenticated owner, provide that owner's defaults
suite and optional snapshot directory, and keep it alive for callbacks/background leases.

Minimal additive patch to existing `AppleDeviceAdapter.swift` (NOT applied here):

```swift
private let extensions: NativeToolExtensions?
public init(extensions: NativeToolExtensions? = nil) { self.extensions = extensions }
// In capabilities, append extensions?.capabilities ?? [].
// At execute entry, before the existing switch:
if let extensions, extensions.capabilities.contains(tool) {
    return await extensions.execute(tool: tool, args: args, context: context ?? .denied)
}
```

The bridge's `DeviceInstance` must create the owner-scoped facade, inject it into
AppleDeviceAdapter, route the registered callback scheme's `onOpenURL` to
`extensions.shortcuts.receive(url)`, and invoke async reset after revocation. Do not
use a global cross-owner `UserDefaults.standard` allowlist or callback instance.

The parent's closed device tool schema/permission map currently recognizes older names
(health.query/write and system.shortcut). It must separately add the strict contracts
above before advertising them through its existing authenticated dispatch. Health
reads require health-domain authority; sources/metadata are sensitive too. All alarm
mutations, health.write_sample, shortcuts.allow/forget/run, maps.navigate and location
permission/background configuration require the appropriate parent write confirmation.
Background/watch requests require explicit opt-in and a revocable bounded subscription
lease; never manufacture an infinite lease. The old `system.shortcut` handoff bypasses
the new allowlist: retire it or route that name to the allowlisted correlated executor.
Do not advertise both paths as interchangeable or allow it to evade the allowlist.
No backend/shared configuration changes were made here.

## OS Requirements

- HealthKit: supported real device, HealthKit capability/`com.apple.developer.healthkit`,
  `NSHealthShareUsageDescription`, and `NSHealthUpdateUsageDescription` for writes.
  Signed iOS/watchOS background delivery needs
  `com.apple.developer.healthkit.background-delivery`. No clinical-record entitlement
  is requested or implied. HealthKit database access may fail while locked.
- Maps/Core Location: no MapKit entitlement for explicit-coordinate network search.
  `NSLocationWhenInUseUsageDescription` for current fixes; iOS Always additionally
  `NSLocationAlwaysAndWhenInUseUsageDescription`. Sandboxed macOS needs the applicable
  location privacy usage key/location entitlement and outgoing-network entitlement.
  This adapter does not enable continuous updates or `UIBackgroundModes: location`.
  Significant-change delivery/relaunch and push timing are controlled by iOS; force-quit
  and suspended processes cannot guarantee prompt execution. CLServiceSession is iOS 18+.
- AlarmKit: iOS 26+, AlarmKit-capable SDK, `NSAlarmKitUsageDescription`, actual granted
  authorization. Countdown Live Activity presentation/controls require the host's
  appropriate Live Activity/WidgetKit target setup (`NSSupportsLiveActivities`) and
  signing. No private Clock API, notification-based imitation, or simulator ringing claim.
- Shortcuts: iOS or macOS foreground host and Shortcuts installed, dedicated callback
  scheme in `CFBundleURLTypes`, appropriate app/scene callback routing. No App Intents
  entitlement is needed just to launch the public URL protocol. URL acceptance alone
  does not prove the shortcut exists or completed; callback origin is not authenticated.

No entitlements, usage descriptions, URL registrations or Xcode targets were silently added.

## Verification

Installed toolchain: Apple Swift 6.3.2, arm64 macOS, Command Line Tools macOS 26.5 SDK.
No full Xcode/iPhone SDK, simulator or XCTest module is installed.

Observed final results: module build exit 0 with no warnings; standalone **59 checks
passed**; Swift syntax parse exit 0; macOS 26 typecheck exit 0 with four legacy MapKit
deprecation warnings; shell syntax check exit 0; no trailing-whitespace matches.
The existing `apple/contract-tests/main.swift` was separately compiled and executed:
both synchronous revocation contracts and asynchronous authorization reproductions
passed. No existing test source was modified.

Commands, from `packages/app/modules/persona-device`:

```bash
swift build --scratch-path /private/tmp/persona-native-extension-build --target PersonaDeviceCore
bash apple/extension-contract-tests/run.sh
swiftc -frontend -parse apple/Sources/PersonaDeviceCore/*.swift apple/extension-contract-tests/main.swift
swiftc -target arm64-apple-macosx26.0 -typecheck apple/Sources/PersonaDeviceCore/*.swift
```

The standalone test compiles all existing core files plus the new source; it executes
real allowlist persistence, strict argument validation, original lease cancellation/
revocation, callback correlation/replay/cancel/error handling, a real constructed
HKQuantitySample's serialization, sleep interval union, watched snapshot slicing,
atomic cache reopen/delete, stale-generation fencing and unsupported-platform envelopes.
It does not substitute a fake AlarmKit, MapKit, HealthKit query, OS prompt or Shortcuts
launch. Metadata test sample construction is not an OS save or health query.

`swift test` was attempted but failed because the existing tests import unavailable
XCTest. The standalone executable is the available execution-contract test path, not
an assertion that XCTest passed. iOS-target syntax parsing succeeds with a macOS-sysroot
warning, but is NOT an iOS typecheck/build. AlarmKit and CLServiceSession branches still
need compilation and runtime acceptance with the actual iPhone SDK. macOS 26 typecheck
can report deprecation warnings for compatibility-only pre-26 MapKit fallbacks; the
package's macOS 14 deployment build is clean.

Physical-device acceptance still required: signed HealthKit reads/writes and per-type
denial, protected-data lock race, deletion/anchor continuation, observer wake/revocation,
location Always/suspension/force-quit, MapKit route and Maps handoff, AlarmKit ringing/
pause/resume/cancel, and actual Shortcuts success/error/cancel/timeout callbacks. No
commit, integration, install, deploy or daemon restart was performed.
