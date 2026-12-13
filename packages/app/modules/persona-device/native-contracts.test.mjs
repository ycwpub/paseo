import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
test("Swift mutations check bounded authority at the actual OS commit", () => {
  const paths = [
    "ContactsAdapter",
    "EventKitAdapter",
    "NotificationsAdapter",
    "SystemAdapter",
    "HealthAdapter",
    "HomeAdapter",
  ];
  for (const name of paths) {
    const text = source(`apple/Sources/PersonaDeviceCore/${name}.swift`);
    assert.match(text, /try a\.context\.check\(\)/, name);
  }
  assert.match(
    source("apple/Sources/PersonaDeviceCore/ContactsAdapter.swift"),
    /try a\.context\.check\(\)\s+try store\.execute\(save\)/,
  );
  assert.match(
    source("apple/Sources/PersonaDeviceCore/EventKitAdapter.swift"),
    /try a\.context\.check\(\)\s+try store\.save\(e/,
  );
  assert.match(
    source("apple/Sources/PersonaDeviceCore/SystemAdapter.swift"),
    /prepareToPlay\(\); try a\.context\.check\(\); player\.play\(\)/,
  );
  assert.match(
    source("apple/Sources/PersonaDeviceCore/HealthAdapter.swift"),
    /try a\.context\.check\(\)\s+try await store\.save\(sample\)/,
  );
  assert.match(
    source("apple/Sources/PersonaDeviceCore/HomeAdapter.swift"),
    /try a\.context\.check\(\)\s+try await characteristic\.writeValue/,
  );
});
test("Android checks authority after provider discovery and before each commit", () => {
  assert.match(
    source("android/src/main/java/sh/paseo/persona/ContactsAdapter.kt"),
    /execution\.check\(\)\s+val results = resolver\.applyBatch/,
  );
  assert.match(
    source("android/src/main/java/sh/paseo/persona/CalendarAdapter.kt"),
    /execution\.check\(\)\s+val id = if \(create\) resolver\.insert/,
  );
  assert.match(
    source("android/src/main/java/sh/paseo/persona/SystemAdapter.kt"),
    /execution\.check\(\)\s+try \{ context\.startActivity/,
  );
});
test("committed contact lookup is isolated from pre-commit failure classification", () => {
  const text = source("android/src/main/java/sh/paseo/persona/ContactsAdapter.kt");
  assert.match(text, /committedContactResult\(/);
  assert.ok(text.indexOf("committedContactResult(") > text.indexOf("resolver.applyBatch"));
  assert.match(
    source("android/src/main/java/sh/paseo/persona/AndroidDeviceAdapter.kt"),
    /catch \(error: NativeUnknown\)/,
  );
});
test("Expo bridges carry the lease and provide synchronous revocation", () => {
  assert.match(source("apple/PersonaDeviceModule.swift"), /Function\("cancelExecution"\)/);
  assert.match(
    source("android/src/expo/sh/paseo/persona/PersonaDeviceModule.kt"),
    /Function\("cancelExecution"\)/,
  );
  for (const path of [
    "apple/PersonaDeviceModule.swift",
    "android/src/expo/sh/paseo/persona/PersonaDeviceModule.kt",
  ])
    assert.match(source(path), /expiresAt/);
});
test("Accessibility resolves fresh target sensitivity before text, global action and gesture dispatch", () => {
  const text = source("android/src/main/java/sh/paseo/persona/PersonaAccessibilityService.kt");
  assert.match(text, /safetyGate\.evaluate/);
  assert.match(text, /viewIdResourceName/);
  assert.match(text, /deviceConfirmation/);
  assert.match(text, /requireSafe\("input_text"/);
  assert.match(text, /requireSafe\("tap_xy"/);
  assert.match(text, /requireSafe\("global_action"/);
});
