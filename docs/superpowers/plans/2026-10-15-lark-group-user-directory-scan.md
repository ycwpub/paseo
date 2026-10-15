# Lark Group User Directory Scan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scan recent Lark group history with the bot identity, persist deduplicated human senders
in Paseo's local directory, and select reminder recipients only from that directory.

**Architecture:** A new optional directory RPC accepts one bot-scoped group and a bounded lookback.
`LarkDirectoryService` calls only `adapter.listChatMessages`, passes normalized messages through a
pure collector, and upserts identities into `LarkDirectoryStore`. The contact page invokes the RPC;
the reminder audience field runs in local-only mode.

**Tech Stack:** TypeScript, Zod protocol schemas, Lark bot REST adapter, file-backed directory store,
React Native settings UI, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-15-lark-group-user-directory-scan-design.md`

## Global Constraints

- Maximum lookback is seven days.
- Use bot identity only; no user-token fallback.
- Do not change requested Lark scopes or contact visibility.
- Do not call any Lark message/chat write API.
- Store only human senders with valid `ou_` IDs.
- Preserve existing local email and first-message fields.
- Reminder recipients come from the local directory only.

---

### Task 1: Protocol and sender collector

**Files:**

- Create: `packages/protocol/src/channel/lark/directory-group-user-scan-rpc-schemas.ts`
- Modify: `packages/protocol/src/extension-message-schemas.ts`
- Modify: `packages/protocol/src/extension-resource-exports.ts`
- Modify: `packages/protocol/src/messages.ts`
- Create:
  `packages/server/src/server/channels/lark/lark-directory-group-user-scan.ts`
- Test:
  `packages/server/src/server/channels/lark/lark-directory-group-user-scan.test.ts`

**Interfaces:**

- Request: `channel.lark.directory.scan_group_users.request`.
- Response: `channel.lark.directory.scan_group_users.response`.
- Collector:
  `collectLarkGroupDirectoryUsers({ appId, rawMessages }): { identities; scannedMessageCount }`.

- [ ] Write schema and collector RED tests for lookback bounds, deduplication, newest names, invalid
      IDs, and bot sender exclusion.
- [ ] Run focused tests and confirm RED.
- [ ] Implement schemas, registrations, feature flag, and collector.
- [ ] Run focused tests to GREEN.

### Task 2: Bot-only service and session routing

**Files:**

- Modify: `packages/server/src/server/channels/lark/lark-directory-service.ts`
- Modify: `packages/server/src/server/channels/lark/lark-channel-service.ts`
- Modify: `packages/server/src/server/channels/lark/lark-channel-session.ts`
- Test: `packages/server/src/server/channels/lark/lark-directory-service.test.ts`
- Test: `packages/server/src/server/channels/lark/lark-channel-session-directory.test.ts`
- Modify: `packages/server/src/server/websocket-server.ts`

**Interfaces:**

- `scanGroupUsers(appId, chatId, lookbackMinutes)` returns saved users and scanned message count.
- The service calls only `adapter.listChatMessages`.

- [ ] Write RED tests proving bot identity, no user lookup/send calls, automatic persistence, status
      refresh, and error responses.
- [ ] Implement the service, channel facade, session dispatch/error routing, and capability flag.
- [ ] Run service/session tests to GREEN.

### Task 3: Client and contact-directory UI

**Files:**

- Modify: `packages/client/src/daemon-client.ts`
- Modify: `packages/client/src/daemon-resource-rpc-client.ts`
- Modify: `packages/client/src/index.ts`
- Create:
  `packages/app/src/screens/settings/channels/lark-contact-group-user-scan-range.ts`
- Test:
  `packages/app/src/screens/settings/channels/lark-contact-group-user-scan-range.test.ts`
- Create:
  `packages/app/src/screens/settings/channels/lark-contact-group-user-scan.tsx`
- Modify: `packages/app/src/screens/settings/channels/use-lark-channel.ts`
- Modify:
  `packages/app/src/screens/settings/channels/lark-contact-directory-section.tsx`
- Modify: `packages/app/src/screens/settings/channels/lark-channel-section.tsx`

**Interfaces:**

- Client method `scanLarkDirectoryGroupUsers`.
- Hook method `scanDirectoryGroupUsers`.
- UI defaults to seven days and selects a local group for the selected bot.

- [ ] Write range and capability-gating RED tests.
- [ ] Implement client RPC, hook, scan form, status refresh, and result summary.
- [ ] Run client/app tests to GREEN.

### Task 4: Reminder local-only recipients and verification

**Files:**

- Modify: `packages/app/src/screens/settings/channels/lark-directory-fields.tsx`
- Modify:
  `packages/app/src/screens/settings/channels/lark-reminder-audience-fields.tsx`
- Modify: `packages/app/src/screens/settings/channels/lark-reminder-section.tsx`
- Test: `packages/app/src/screens/settings/channels/lark-reminder-section.test.tsx`
- Modify: `docs/extension-development-standard.md`

**Interfaces:**

- `LarkUserDirectoryField.localOnly` hides remote email lookup.

- [ ] Add a RED reminder test proving email lookup is absent and local directory selection is used.
- [ ] Implement local-only mode and update reminder validation copy.
- [ ] Run focused protocol/server/client/app tests.
- [ ] Run lint, typecheck, format, file-budget, and diff checks.
- [ ] Commit all changes.
