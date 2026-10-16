# Agent Conversation Sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generate immutable read-only Agent conversation snapshots as a static HTTP page and a downloadable long SVG image.

**Architecture:** The Server owns snapshot extraction, persistence and rendering. Authenticated Session RPCs create or revoke a random capability URL, while public GET routes only render the immutable snapshot and expose no App runtime. A reusable App dialog invokes the RPCs and is mounted in the active Agent panel.

**Tech Stack:** TypeScript, Zod, Node.js file persistence, Express, SVG, React Native/Expo, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-17-agent-conversation-sharing-design.md`

## Global Constraints

- Static shares never expose hidden prompts, credentials, tool input or mutable Agent APIs.
- Share IDs are unguessable and path validated.
- HTML and SVG contain no scripts or external resources and escape all user content.
- Existing App/daemon combinations remain compatible through optional RPCs and capability gating.
- Default UI copy is Simplified Chinese.
- Only focused tests run locally; full lint, typecheck, format and build checks still run.

---

### Task 1: Protocol

**Files:**

- Create: `packages/protocol/src/agent-share-rpc-schemas.ts`
- Create: `packages/protocol/src/agent-share-rpc-schemas.test.ts`
- Modify: `packages/protocol/src/messages.ts`

- [ ] Add failing schema tests for create/delete and optional capability.
- [ ] Add literal `agent.share.create.*` and `agent.share.delete.*` schemas.
- [ ] Wire schemas into Session unions and add optional `agentConversationSharing`.
- [ ] Run the focused protocol test.

### Task 2: Snapshot store and renderers

**Files:**

- Create: `packages/server/src/server/agent-share/agent-share-store.ts`
- Create: `packages/server/src/server/agent-share/agent-share-renderer.ts`
- Create: `packages/server/src/server/agent-share/agent-share.test.ts`

- [ ] Add failing tests for atomic create/read/delete and invalid IDs.
- [ ] Add failing tests for timeline filtering, HTML escaping, static CSP-compatible markup and SVG height/content.
- [ ] Implement one-file-per-share persistence and pure HTML/SVG renderers.
- [ ] Run focused tests.

### Task 3: Service, Session RPC and public routes

**Files:**

- Create: `packages/server/src/server/agent-share/agent-share-service.ts`
- Create: `packages/server/src/server/agent-share/agent-share-session.ts`
- Create: `packages/server/src/server/agent-share/agent-share-session.test.ts`
- Create: `packages/server/src/server/agent-share/agent-share-routes.ts`
- Create: `packages/server/src/server/agent-share/agent-share-routes.test.ts`
- Modify: `packages/server/src/server/session.ts`
- Modify: `packages/server/src/server/bootstrap.ts`
- Modify: `packages/server/src/server/websocket-server.ts`

- [ ] Add failing service/Session tests for full projected history, public Agent validation, URL generation and revocation.
- [ ] Add failing Express route tests for HTML, SVG, 404 and security headers.
- [ ] Implement service, route handlers, Session dispatch and capability.
- [ ] Mount share routes before daemon bearer authentication.
- [ ] Run focused Server tests.

### Task 4: Client and share dialog

**Files:**

- Modify: `packages/client/src/daemon-client.ts`
- Create: `packages/app/src/agent-share/agent-share-dialog.tsx`
- Create: `packages/app/src/agent-share/agent-share.capability-regressions.test.tsx`
- Modify: `packages/app/src/panels/agent-panel.tsx`

- [ ] Add failing wiring regression tests.
- [ ] Add typed create/delete client methods.
- [ ] Implement capability-gated “分享” entry and modal.
- [ ] Support create, copy link, open static page, open long image and revoke with visible pending/error states.
- [ ] Run focused App tests.

### Task 5: Documentation and verification

**Files:**

- Modify: `docs/extension-development-standard.md`

- [ ] Add the feature and security boundary to the branch inventory.
- [ ] Run focused tests, `npm run lint`, `npm run typecheck`, `npm run format`, `npm run format:check`.
- [ ] Run `npm run build:server`, upstream-file budget, source-overlay and diff checks.
- [ ] Review and commit all changes.
