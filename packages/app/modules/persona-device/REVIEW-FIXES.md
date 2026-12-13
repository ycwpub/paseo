# Native Review Fixes

The DeviceTools claim, receipt and ACK schemas remain unchanged. Changes are limited to this module and `src/native-persona`.

## Authority And Ownership

`PersonaExecutor` passes `expiresAt`, `currentAuthority` and an abort signal to the adapter. The parent must pass its session revocation signal, call `cancel(claim)` for cancellation and `dispose()` on logout or registration replacement. An authority callback change must also abort the session signal: a JavaScript callback cannot be synchronously queried from a native permission continuation.

The Expo bridge carries a unique execution ID and expiration, and forwards aborts through synchronous `cancelExecution`. Swift and Kotlin retain revocation tombstones, including cancel-before-execute delivery, and check the live lease immediately before each existing OS write. A mutation already submitted to the OS cannot be undone by cancellation and is never replayed.

Existing Apple provider commit sites use `Arguments.context.check()`, including HealthKit and HomeKit. Advanced Apple target and screen files under `native/persona` belong to another agent and were not modified. New advanced providers must preserve the context across authorization/discovery, check it at their own OS commit, and connect parent revocation to their native authority.

## Contacts And Accessibility

After Android Contacts `applyBatch` returns, aggregate lookup failures, including a missing cursor or revoked read permission, produce `unknown`. The strict existing outcome's error message retains the raw contact URI as stable evidence. The journal preserves that receipt and does not replay the insertion.

Android Accessibility inspects a fresh bounded tree and target labels/resource IDs at text and coordinate input. Payment, OTP, password, biometric and graphic CAPTCHA conditions gate execution. Payment blocking is on and OTP automation is off by default. Only phone-local settings or a target-bound `deviceConfirmation` callback may release a gate; remote Boolean confirmation is not accepted. Parent must clear screen authorization and confirmation callbacks on logout. Screen methods remain separate from the existing DeviceTools catalog.

## Verification

Run `bash packages/app/modules/persona-device/verify-contracts.sh` from the checkout. It runs source contracts and compiled Swift/Kotlin behavioral reproductions without an Android SDK, installs or downloads. Set `JAVA_HOME` to an available JDK and optionally `KOTLIN_COMPILER_LIB` to a cached Gradle `lib` directory. It does not prove Android framework or Expo glue compilation.

Scoped app tests: `npm exec -- vitest run src/native-persona/executor.test.ts src/native-persona/native-adapter.test.ts src/native-persona/sqlite-journal.test.ts --bail=1` from `packages/app`.

Scoped type check: `npm exec -- tsgo --project packages/app/src/native-persona/tsconfig.json --types node` from the checkout. The explicit Node types are needed for the real SQLite journal test.

Apple core: `swift build --package-path packages/app/modules/persona-device --scratch-path packages/app/modules/persona-device/.build/review --jobs 2`. XCTest cases are retained for full Xcode; this machine's Command Line Tools SDK lacks XCTest. No device permissions, real writes, signing, installation or daemon operations were performed.

Observed here: compiled native behavioral harnesses and five source contracts pass; the macOS module and check executable build and run. Android AAR attempt with cached Gradle, offline and no persistent daemon, stops before Kotlin compilation because `com.android.library:8.10.1` is not cached. Android framework/Expo glue and Apple mobile targets remain uncompiled; no device acceptance is claimed.
