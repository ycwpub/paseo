# Native Host Binding Evidence

Date: 2026-12-12. Worktree: `/private/tmp/paseo-persona-parity-20261212`.

## Delivered Boundary

The Expo application now starts its native host from `src/native-persona/entry.ts`, after the existing application entry point. It reuses `HostRuntimeStore`'s current authenticated daemon client and the existing `persona.query.request` / `persona.mutate.request` envelopes. No independent socket, daemon account login, or replacement wire protocol is introduced.

`native-admission.ts` persists owner-scoped pairing records, hashed single-use nonces, the fixed `device` role, hashed enrollment credentials, registration revisions, and requests in the daemon SQLite database. Enrollment and approval require the current authenticated owner session. Credentials resolve to `device:<deviceId>` only inside that approving owner's live session; they cannot authorize owner settings, enrollment, request creation, other modules, or another owner's device. They are not daemon authentication tokens.

The production bootstrap checks the original AgentManager pending permission tuple: owner, active non-daemon-owned Agent, exact permission ID, tool kind, and tool name. Both modern admission and the existing `DeviceToolsAuthority` use that resolver. No supplied permission boolean is accepted. Advanced requests use the new typed `NativeHostCallSchema`; legacy device-tool schemas remain intact.

The client registers actual native capabilities, connects, handles foreground confirmation, claims work, durably reserves a SQLite journal entry before execution, and sends a fenced receipt. It polls cancellation while native operations are waiting for OS authorization. Logout immediately aborts the lease; owner-session loss and source cleanup invalidate daemon requests. Interrupted writes remain `unknown`, never successful or automatically retried. Failed/uncertain fenced receipts can be acknowledged after cancellation without restoring permission. Lost ACKs replay the receipt, not the OS effect. Idle hosts adopt owner capability revisions without re-enabling disabled tools.

Advertised capabilities are stored separately from enabled capabilities. Registration cannot silently restore an owner-disabled tool or Health grant. Health requires a separate local setting, a daemon grant, and OS authorization. `system.shortcut` is excluded from the modern capability schema and rejected by native execution; only completion-aware `shortcuts.run` with the owner/device exact-name allowlist is available.

The existing Apple registry now initializes `NativeToolExtensions` with owner/device-scoped defaults, optional Health snapshots, and the `paseo` callback scheme. Health, Maps, AlarmKit, and completion-aware Shortcuts are registered only when their actual platform modules report availability. The Android registry does not advertise these Apple-only tools. Other owners' new adapter files and `channel-originals.ts` were not edited.

## Exact Settings

Native hosting is disabled by default. The AsyncStorage key is `persona-native-host.settings.v1`:

```json
{ "enabled": false, "serverId": null, "healthOptIn": false, "name": "Paseo native device" }
```

The integration API is `configureNativeHost` from `packages/app/src/native-persona/native-host-config.native.ts`. It accepts exactly those four fields. Enable for an existing authenticated daemon's real `serverId`:

```ts
await configureNativeHost({
  enabled: true,
  serverId,
  healthOptIn: false,
  name: "My phone",
});
```

Keep Paseo foregrounded to approve enrollment and individual writes. A declined pairing is not prompted again on every poll. Retry requires changed settings or a new connection. Session loss during pairing or module initialization cannot redeem or start a host. There is no new settings-screen control in this change; this is an application integration API, not an already deployed user interface.

Credentials are stored in Expo SecureStore under `paseo.native.device.<serverId code points in hexadecimal, joined by hyphens>`. Native modules receive owner ID, device ID, local Health preference, and callback scheme, never the credential. The client journal is `persona-native-<same key>.db`, with entries scoped to owner and device.

For an existing registration, setting `healthOptIn: true` locally makes supported Health modules advertise their tools, but does not automatically re-enable the daemon grant. Query `native-host/devices` using the current owner client, inspect `advertisedCapabilities`, and explicitly grant only the desired subset with the current revision:

```ts
await client.personaMutate("native-host", "setCapabilities", {
  deviceId,
  revision,
  capabilities,
  healthOptIn: true,
});
```

This owner call must not include `nativeToken`. It increments the revision and invalidates older work. Request creation is likewise an owner operation and requires a real pending original Agent permission:

```ts
await client.personaMutate("native-host", "enqueue", {
  requestId,
  agentId,
  permissionId,
  deviceId,
  deadline: Date.now() + 60_000,
  call: { tool: "maps.search", args: { query: "park" } },
});
```

Use owner `native-host/cancel` with `{id: requestId}`, or `native-host/revoke` with `{deviceId}`. Disabling the local setting stops the host; it does not delete historical evidence or undo OS effects.

## Verification

All commands below were run in this worktree; Expo commands use `packages/app` as their working directory.

| Check                                                                                                                                                                                                                                                   | Result                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `npx vitest run packages/server/src/server/persona-parity/native-admission.test.ts packages/server/src/server/persona-parity/native-host.integration.test.ts packages/server/src/server/persona-parity/runtime.test.ts packages/app/src/native-persona` | 57 tests passed across 7 files                                                                          |
| `npm run build -w @getpaseo/protocol`                                                                                                                                                                                                                   | Passed; websocket validators regenerated                                                                |
| `npx tsc -p packages/server/tsconfig.server.typecheck.json --noEmit --incremental false`                                                                                                                                                                | Passed                                                                                                  |
| `npx tsgo -p packages/app/tsconfig.json --noEmit --incremental false`                                                                                                                                                                                   | Passed, full app                                                                                        |
| `npx tsc -p packages/app/src/native-persona/tsconfig.json --noEmit`                                                                                                                                                                                     | Passed, native executor/runner/adapter/journal boundary                                                 |
| `npx oxlint` with the owned native-persona, native-admission, integration-test, and persona-rpc paths                                                                                                                                                   | 0 errors, 0 warnings                                                                                    |
| `swift build --package-path packages/app/modules/persona-device --target PersonaDeviceCore`                                                                                                                                                             | Passed                                                                                                  |
| `swift run --package-path packages/app/modules/persona-device persona-device-check`                                                                                                                                                                     | Passed: unsupported calls, invalid URL, real macOS `system.info`, capability uniqueness                 |
| `npx expo-modules-autolinking resolve --platform apple --json`                                                                                                                                                                                          | Resolves PersonaDevice pod/class and SecureStore 57.0.4                                                 |
| `npx expo config --type public --json`                                                                                                                                                                                                                  | Confirms `paseo`, local module search, usage descriptions, Health/background-delivery/Home entitlements |
| `git diff --check`                                                                                                                                                                                                                                      | Passed                                                                                                  |
| `swift test --package-path packages/app/modules/persona-device`                                                                                                                                                                                         | Blocked: `no such module 'XCTest'` in the available toolchain                                           |

The integrated test uses the real `PersonaRpcClient`, inbound/outbound message schemas, `PersonaParityRuntime`, a temporary physical daemon SQLite database, and the real `SQLitePersonaJournal` SQL on a second physical SQLite database. Its native executor fixture creates a real exclusive file. Tests prove foreground approval, owner isolation, capability revisions, durable receipt ACK/replay, cancellation, logout, and Agent-permission revocation. They do not prove iOS clipboard execution. Test directories are cleaned after each test; they are not production data.

The adapter/configuration tests use module and app-lifecycle fixtures. The Swift executable uses the actual macOS adapter for `system.info`; it does not validate mobile OS prompts, HealthKit authorization, Maps handoff, AlarmKit alarms, or Shortcuts completion.

## Remaining Gaps

- No iOS/Android application was built, installed, signed, or executed on a device in this task. Health, Maps, AlarmKit, background location, and Shortcuts require native-device acceptance. Expo Go cannot load this local native module.
- Standalone targets under `native/persona/apple/Targets` still require a concrete authenticated parent `PaseoNativeSession` registration. The Expo device host is bound, but this change does not claim standalone macOS/watchOS/visionOS target transport is finished. No independent native login or fabricated success was added to hide that gap.
- Swift XCTest execution needs a toolchain providing XCTest. Core compilation and the executable check are separate evidence, not substitutes for those tests.
- Requests depend on a genuine pending original Agent tool permission. There is no bypass or synthetic production permission to make a demonstration succeed.

No commits, merges, product installation, shared daemon startup/restart, external messages, or production native effects were performed. Parallel owners' work remains in place.
