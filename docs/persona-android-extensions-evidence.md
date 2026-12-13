# Android Native Extensions Evidence

Date: 2026-12-12. Workspace: `/private/tmp/paseo-persona-parity-20261212`.

Scope: Android side of gap 18 (N10/N20) and the N13 narrow detail. Files added or edited are
under `packages/app/modules/persona-device/android/**` plus this NEW document. No file outside
that module was edited; `host-runner.ts`, `persona-device/apple/**`, and `server/protocol` were
left untouched. No commit, install, daemon restart, or shared-daemon operation was performed.

Reference: `/Users/bytedance/paseo/persona/android/platform/phonetools/src/main/kotlin/persona/platform/phonetools/{Health,HealthRecords}.kt`
and `control/{PhoneControlRuntime,PhoneControlNotificationListener}.kt`.

## Implemented Source

| New / edited source (Android)             | Real behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HealthConnectAdapter.kt` (NEW)           | `health.types`, `health.request_access`, `health.samples`, `health.sources`, `health.summary`, `health.write_sample`. Availability-gated on `HealthConnectClient.getSdkStatus`; advertises nothing and every call returns an explicit unsupported/unavailable envelope when Health Connect is missing or out of date. Per-type access (`granted` / `not_granted` / `unavailable`) is derived from Health Connect's permission controller and the build's declared manifest permissions, never guessed. Samples page through Health Connect's page token via an opaque URL-safe anchor; summary aggregates per local day (`aggregateGroupByPeriod`); sources list the reading packages/devices; write submits one bounded sample and returns the id Health Connect assigned. |
| `ScreenAdapter.kt` (NEW)                  | Dispatches `screen.tree`, `screen.screenshot`, `screen.tap`, `screen.text`, `screen.global_action` to `PersonaAccessibilityService`. It only resolves a tool to an operation; authorization, the bounded tree/screenshot/gesture/text safety gate, and device confirmation remain enforced inside the service.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PersonaNotificationBuffer.kt` (NEW)      | Bounded (200), in-memory retained system-notification feed. Written only by the listener while notification access is connected AND retention is opted in; cleared on disconnect/disable; Paseo's own notifications skipped; nothing logged or persisted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PersonaNotificationReceiver.kt` (edited) | `PersonaMediaListener` is now a real `NotificationListenerService`: it seeds and records incoming system notifications into `PersonaNotificationBuffer` behind the connection + opt-in gate, in addition to the existing media-session binding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `AndroidDeviceAdapter.kt` (edited)        | Advertises screen + retained-notification tools (health tools only when Health Connect is available) and dispatches all of them; adds `installScreenGate` / `clearScreenGate` / `setNotificationRetention` binding methods.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `AndroidManifest.xml` (edited)            | Kept all existing permissions. Added the Health Connect runtime read/write permissions for the eight read metrics and five writable metrics, plus a `<queries>` entry for `com.google.android.apps.healthdata`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `build.gradle.kts` (edited)               | Added `androidx.health.connect:connect-client:1.1.0`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Health read metrics exposed: steps, distance, active_energy, heart_rate, resting_heart_rate,
sleep, weight, resting_energy. `health.write_sample` accepts steps, distance, active_energy,
weight, sleep. iOS aliases (`step_count`, `body_mass`, `sleep_analysis`, `active_energy_burned`,
`basal_energy_burned`) are accepted. `health.workouts`, `health.workout_detail`, `health.watch`
and `health.unwatch` are not advertised on Android — matching the original Android source, which
has no phone-health watch and reads exercise records rather than a workout summary API.

## Authorization Callback Binding Interface

`AndroidDeviceAdapter` exposes these for the later unified wiring (the authenticated session /
host-runner stage, which is NOT connected by this task):

```kotlin
fun installScreenGate(
    authorized: (String) -> Boolean,
    deviceConfirmation: ((ActionRiskContext, GateDecision.RequirePhone) -> Boolean)? = null,
    safetyConfig: () -> SafetyGateConfig = { SafetyGateConfig() },
)
fun clearScreenGate()
fun setNotificationRetention(enabled: Boolean)
```

`authorized` answers per-operation screen permission (`screen.accessibility`, `screen.input`,
`screen.capture`). `deviceConfirmation` is the phone-local, target-bound confirmation the safety
gate demands for payment / OTP / biometric targets; it must never be a remote Boolean.
`installScreenGate` writes the process-wide `PersonaAccessibilityService` companion fields, so it
survives adapter re-creation; `clearScreenGate` restores default-deny. Without these bindings the
service's own `require` / `requireSafe` reject every screen operation with `permission_denied`.

## Dispatch And Protocol Handoff

`AndroidDeviceAdapter.execute` now routes screen tools and `notifications.read_retained`, and the
Expo `PersonaDeviceModule` already exposes `execute`/`capabilities`. The `health.*` names are
already accepted by `NativeHostToolSchema`. The new `screen.*` and `notifications.read_retained`
names are NOT yet in `NativeHostToolSchema`, so `native-adapter.native.ts` currently drops them
during registration — this is the remaining host-runner/protocol wiring, intentionally left for
that stage:

| Tool                          | Args                                          | Returns                                            |
| ----------------------------- | --------------------------------------------- | -------------------------------------------------- |
| `screen.tree`                 | empty                                         | bounded `nodes` + `count`                          |
| `screen.screenshot`           | empty                                         | `mimeType`, `width`, `height`, `base64` PNG        |
| `screen.tap`                  | `x`, `y`, optional `toX`, `toY`, `durationMs` | `dispatched`                                       |
| `screen.text`                 | `text`                                        | `entered`, `characters`                            |
| `screen.global_action`        | `action` in back/home/recents/notifications   | `dispatched`                                       |
| `notifications.read_retained` | optional `limit`                              | retained `notifications`, `scope: system_retained` |

The parent must add those six names to the closed device-tool/native schema, grant the screen
tools write-style foreground confirmation and the retained-notification read its own scope, and
bind `installScreenGate`/`clearScreenGate`/`setNotificationRetention` to the authenticated
session before advertising them through the existing dispatch.

## Verification

Run from `packages/app/modules/persona-device`:

```bash
bash verify-contracts.sh
```

Observed: 5 Node contract tests pass; Swift contracts pass; Kotlin JVM contracts pass.

Kotlin syntax/semantic check (the only Kotlin compiler on this machine is the one embedded in the
Gradle 8.14.3 distribution; `kotlinc` is not on PATH):

```bash
LIB="$HOME/.gradle/wrapper/dists/gradle-8.14.3-bin/"*"/gradle-8.14.3/lib"
STDLIB=$(ls "$LIB"/kotlin-stdlib-*.jar | head -1)
"$JAVA_HOME/bin/java" -cp "$LIB/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -classpath "$STDLIB" -d /tmp/out.jar \
  android/src/main/java/sh/paseo/persona/*.kt
```

Result: zero parse/syntax errors and zero unresolved references to the module's own symbols; the
only diagnostics are unresolved `android` / `androidx.health` / `kotlinx` / `org.json` references,
because no Android SDK platform, AGP, or Health Connect AAR is present on this machine. These are
recorded as build blockers below, not as a fake "compiles".

## Build And Device Blockers (real, remaining)

- No Android Gradle Plugin or Android SDK platform (`compileSdk 35`) is installed; only
  `android-commandlinetools` (cmdline-tools, no platforms) is present. An AGP build cannot run here.
- `androidx.health.connect:connect-client:1.1.0` is not cached and could not be resolved; the
  `HealthConnectAdapter` therefore has not been compiled against the real SDK signatures.
- No `kotlinc` on PATH (the Gradle-embedded compiler above was used for the syntax check).
- Real-device acceptance still required: Health Connect availability/per-type permission dialogs
  and reads/writes, accessibility service enablement and the `authorized`/`deviceConfirmation`
  path, and system notification access granting.

## Coverage Mapping

- Gap 18 N20 (Android Accessibility execution binding): screen dispatch now exists in
  `AndroidDeviceAdapter`/`ScreenAdapter`, and the authorization callback binding interface is
  exposed; the host-runner/protocol connection is the remaining step.
- Gap 18 N10 (Android Health Connect): `HealthConnectAdapter.kt` now implements list/read/write/
  permission with availability gating.
- N13 narrow detail: retained system-notification reading now exists via a real
  `NotificationListenerService` (`PersonaMediaListener`) + `PersonaNotificationBuffer`, behind
  notification-access connection and explicit opt-in gates.
