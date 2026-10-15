# bytedcli Lark Auth Monitor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detect and repair missing bytedcli Lark login with the existing global authorization
dialog pattern.

**Architecture:** A daemon-scoped auth service discovers and invokes bytedcli, stores only an
in-memory completion token, and exposes status/start/verify RPCs. The App permission monitor invokes
those RPCs on connection and daily, then opens returned URLs through the existing safe external URL
opener.

**Tech Stack:** TypeScript, Node `execFile`, executable resolution, Zod extension RPC schemas,
DaemonSession, React Native global modal, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-16-bytedcli-lark-auth-monitor-design.md`

## Global Constraints

- Missing bytedcli is silent.
- `needs_refresh` with an available user identity counts as logged in.
- Start login only when installed and not logged in.
- Never return, persist, or log completion/access/refresh tokens.
- Remove `LARKSUITE_CLI_USER_ACCESS_TOKEN` from every bytedcli Lark auth command.
- Check immediately and every 24 hours.
- Keep protocol fields and feature gates optional for old clients/daemons.

---

### Task 1: Auth service and parsers

**Files:**

- Create: `packages/server/src/server/bytedcli-lark-auth-service.ts`
- Test: `packages/server/src/server/bytedcli-lark-auth-service.test.ts`

**Interfaces:**

- `getStatus(): Promise<BytedcliLarkAuthStatus>`
- `startAuthorization(): Promise<BytedcliLarkAuthStartResult>`
- `verifyAuthorization(): Promise<BytedcliLarkAuthStatus>`

- [x] Write RED tests for missing executable, ready/needs-refresh status, missing login, URL/token
      extraction, command environment, and verify completion.
- [x] Implement bounded `execFile` runner, recursive JSON field extraction, state parsing, and
      in-memory challenge replacement.
- [x] Run service tests to GREEN.

### Task 2: Protocol, Session, and Client RPC

**Files:**

- Create: `packages/protocol/src/daemon/bytedcli-lark-auth-rpc-schemas.ts`
- Modify: `packages/protocol/src/extension-message-schemas.ts`
- Modify: `packages/protocol/src/extension-resource-exports.ts`
- Modify: `packages/protocol/src/messages.ts`
- Modify: `packages/server/src/server/session/daemon/daemon-session.ts`
- Modify: `packages/server/src/server/session.ts`
- Modify: `packages/server/src/server/websocket-server.ts`
- Modify: `packages/client/src/daemon-client.ts`
- Modify: `packages/client/src/daemon-resource-rpc-client.ts`
- Test: `packages/server/src/server/session/daemon/daemon-session.capability-regressions.test.ts`
- Test: `packages/client/src/daemon-resource-rpc-client-bytedcli-lark-auth.test.ts`

- [x] Write RED protocol/session/client routing tests.
- [x] Register optional RPCs, advertise the feature, inject one daemon-scoped service, and route
      status/start/verify.
- [x] Build protocol/client and run tests to GREEN.

### Task 3: Global authorization dialog

**Files:**

- Modify: `packages/app/src/components/permission-authorization-monitor.tsx`
- Modify: `packages/app/src/components/permission-authorization-monitor.test.tsx`
- Modify: `docs/extension-development-standard.md`

- [x] Write RED tests for silent missing install, automatic challenge start, clickable URL, link
      regeneration, successful verify dismissal, and daily recheck.
- [x] Add a feature-gated Host monitor that reuses `AuthorizationNoticeDialog`.
- [x] Update the feature inventory and run focused tests.
- [x] Run lint, typecheck, format, file budget, and diff checks.
- [x] Commit all changes.
