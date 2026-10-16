# Security Request History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 30-day global and Project-scoped external-proxy/tool-audit request history, request-type summaries, batch deletion, and exact allow/block rule generation.

**Architecture:** A protocol-owned normalized history shape is persisted by one Server store over the existing HTTP and tool JSONL files. A dedicated Session handler exposes capability-gated list/delete RPCs. Reusable App history models, query hooks, and UI sections serve both Host Security and Project Security while existing config writers remain the authority for generated rules.

**Tech Stack:** TypeScript, Zod WebSocket schemas, Node.js atomic JSONL persistence, React Native/Expo, TanStack Query, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-16-security-request-history-design.md`

## Global Constraints

- Retain request history for exactly 30 days and cap each history kind at 20,000 records.
- Never persist URL query/hash/userinfo, headers, bodies, tool input, Hook input/output/environment, or credentials.
- A history action creates an exact HTTP or Provider/tool rule in the selected global or Project layer.
- Host history includes Project and no-Project records; Project history is restricted server-side to one Project.
- New protocol messages and `securityRequestHistory` capability remain optional and backward-compatible.
- Default user-visible copy on `feature_paseo` is Simplified Chinese.
- Update `docs/extension-development-standard.md` in the feature commit.
- Run only changed and directly related Vitest files locally; never run the full test suite.

---

### Task 1: Protocol contract and normalized request types

**Files:**

- Create: `packages/protocol/src/security/request-history-rpc-schemas.ts`
- Create: `packages/protocol/src/security/request-history-rpc-schemas.test.ts`
- Modify: `packages/protocol/src/messages.ts`

**Interfaces:**

- Produces:
  - `SecurityRequestHistoryRecord`
  - `SecurityRequestTypeSummary`
  - `SecurityRequestHistoryListRequestSchema`
  - `SecurityRequestHistoryListResponseSchema`
  - `SecurityRequestHistoryDeleteRequestSchema`
  - `SecurityRequestHistoryDeleteResponseSchema`
  - optional `server_info.features.securityRequestHistory`

- [ ] **Step 1: Write the failing protocol tests**

Cover a global HTTP list request, Project tool list request, batch delete request, discriminated HTTP/tool response rows, optional pagination, and old `server_info` parsing without the capability.

```ts
expect(
  SecurityRequestHistoryListRequestSchema.parse({
    type: "security.request_history.list.request",
    requestId: "req-1",
    scope: "project",
    projectId: "prj_1",
    kind: "tool_audit",
    limit: 50,
  }),
).toMatchObject({ projectId: "prj_1", kind: "tool_audit" });
```

- [ ] **Step 2: Run the protocol test and verify RED**

Run:

```bash
npx vitest run packages/protocol/src/security/request-history-rpc-schemas.test.ts --bail=1
```

Expected: fail because the schemas do not exist.

- [ ] **Step 3: Implement pure Zod schemas and wire both message unions**

Use a discriminated union on `requestType.kind`. Keep response-only display fields nullable or optional and add:

```ts
// COMPAT(securityRequestHistory): added in v0.7.0, remove gate after 2027-10-16.
securityRequestHistory: z.boolean().optional();
```

- [ ] **Step 4: Run the protocol test and verify GREEN**

Run the Task 1 command. Expected: pass.

### Task 2: Unified atomic history store

**Files:**

- Create: `packages/server/src/server/project-call-permissions/security-request-history-store.ts`
- Create: `packages/server/src/server/project-call-permissions/security-request-history-store.test.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-call-audit-store.ts`

**Interfaces:**

- Consumes: protocol history records and request types from Task 1.
- Produces:

```ts
class SecurityRequestHistoryStore {
  appendExternalProxy(input: AppendExternalProxyHistoryInput): Promise<void>;
  appendToolAudit(input: AppendToolAuditHistoryInput): Promise<void>;
  list(input: SecurityRequestHistoryQuery): SecurityRequestHistoryPage;
  delete(input: SecurityRequestHistoryDeleteInput): SecurityRequestHistoryDeleteResult;
}
```

- [ ] **Step 1: Write the failing store tests**

Use a real temporary directory and injected clock/ID factory. Assert normalized HTTP output, no query/hash/userinfo, stable tool type, Project filter, newest-first cursor pagination, 30-day purge, 20,000 hard cap through a small injected cap, malformed-line tolerance, legacy record conversion, and scoped atomic batch deletion.

- [ ] **Step 2: Run the store test and verify RED**

```bash
npx vitest run packages/server/src/server/project-call-permissions/security-request-history-store.test.ts --bail=1
```

- [ ] **Step 3: Implement the store**

Share parsing, retention and atomic rewrite code across the two physical files. Use deterministic legacy IDs derived from file kind, timestamp and line index. `list()` returns records and summaries for the requested kind/scope.

- [ ] **Step 4: Adapt `ProjectCallAuditStore`**

Delegate HTTP history appends to the unified store while preserving existing RPC audit behavior and the current `ProjectCallAuditStore.list()` compatibility surface.

- [ ] **Step 5: Run store and legacy audit tests**

```bash
npx vitest run \
  packages/server/src/server/project-call-permissions/security-request-history-store.test.ts \
  packages/server/src/server/project-call-permissions/project-call-audit-store.capability-regressions.test.ts \
  --bail=1
```

Expected: pass.

### Task 3: Record complete HTTP and tool decisions

**Files:**

- Modify: `packages/server/src/server/project-call-permissions/project-call-authorizer.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-tool-audit-bridge.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-tool-auditor.ts`
- Test: `packages/server/src/server/project-call-permissions/project-call-authorizer.capability-regressions.test.ts`
- Test: `packages/server/src/server/project-call-permissions/project-tool-audit-bridge.test.ts`

**Interfaces:**

- Consumes: `SecurityRequestHistoryStore` from Task 2.
- Produces: one normalized record per HTTP boundary decision and one per tool decision, including Project display-name snapshot and `deniedLayer`.

- [ ] **Step 1: Add failing HTTP and tool recording tests**

Assert one row per request, exact Project identity, allowed/denied outcome, layer, request type, and no sensitive payload.

- [ ] **Step 2: Run both tests and verify RED**

```bash
npx vitest run \
  packages/server/src/server/project-call-permissions/project-call-authorizer.capability-regressions.test.ts \
  packages/server/src/server/project-call-permissions/project-tool-audit-bridge.test.ts \
  --bail=1
```

- [ ] **Step 3: Route both audit paths through the unified store**

Extend the narrow Project registry shape with `displayName`/`customName`, pass a Project-name snapshot into append calls, and replace direct `appendFileSync` in the tool bridge. Preserve the existing fail-closed tool decision and legacy audit callback APIs.

- [ ] **Step 4: Run the tests and verify GREEN**

Run the Task 3 command. Expected: pass.

### Task 4: Capability-gated list and batch-delete RPC

**Files:**

- Create: `packages/server/src/server/project-call-permissions/security-request-history-session.ts`
- Create: `packages/server/src/server/project-call-permissions/security-request-history-session.test.ts`
- Modify: `packages/server/src/server/session.ts`
- Modify: `packages/server/src/server/bootstrap.ts`
- Modify: `packages/server/src/server/websocket-server.ts`
- Test: `packages/server/src/server/websocket-server.relay-reconnect.test.ts`

**Interfaces:**

- Consumes: Task 1 RPC schemas and Task 2 store.
- Produces:

```ts
class SecurityRequestHistorySession {
  handleList(request: SecurityRequestHistoryListRequest): Promise<void>;
  handleDelete(request: SecurityRequestHistoryDeleteRequest): Promise<void>;
}
```

- [ ] **Step 1: Write failing Session tests**

Cover Host list, Project list, unknown Project, Project-filtered delete, attempted cross-Project delete, deletion count, and retention metadata.

- [ ] **Step 2: Run the Session test and verify RED**

```bash
npx vitest run packages/server/src/server/project-call-permissions/security-request-history-session.test.ts --bail=1
```

- [ ] **Step 3: Implement the focused Session handler and thin routing**

Construct one store during bootstrap, inject it into Session, dispatch the two RPCs before miscellaneous routing, and emit structured errors through the matching response.

- [ ] **Step 4: Advertise the capability**

Set `securityRequestHistory: true` in current Server features and add the optional WebSocket feature override used by tests.

- [ ] **Step 5: Run Session and capability tests**

```bash
npx vitest run \
  packages/server/src/server/project-call-permissions/security-request-history-session.test.ts \
  packages/server/src/server/websocket-server.relay-reconnect.test.ts \
  --bail=1
```

Expected: pass.

### Task 5: App client, query state and exact-rule model

**Files:**

- Modify: `packages/client/src/daemon-client.ts`
- Create: `packages/app/src/screens/settings/security/security-request-history-model.ts`
- Create: `packages/app/src/screens/settings/security/security-request-history-model.test.ts`
- Create: `packages/app/src/screens/settings/security/use-security-request-history.ts`

**Interfaces:**

- Consumes: Task 1 RPC types.
- Produces:
  - `DaemonClient.listSecurityRequestHistory(input)`
  - `DaemonClient.deleteSecurityRequestHistory(input)`
  - `useSecurityRequestHistory({ serverId, scope, projectId, kind, enabled })`
  - exact global/Project rule draft builders and duplicate detection.

- [ ] **Step 1: Write failing model tests**

Assert HTTP and tool summary labels, exact allow/deny drafts, generated IDs, correct global/Project destination, duplicate detection, Project display fallback, and relative time-independent timestamp formatting inputs.

- [ ] **Step 2: Run the model test and verify RED**

```bash
npx vitest run packages/app/src/screens/settings/security/security-request-history-model.test.ts --bail=1
```

- [ ] **Step 3: Add typed client methods and query hook**

Use the existing correlated RPC helper in `DaemonClient`, TanStack query pagination state, explicit pending/error states, and cache invalidation after deletion.

- [ ] **Step 4: Implement pure rule builders**

HTTP drafts use exact host/path and singleton method/protocol/port constraints. Tool drafts use exact Provider and tool matcher. Do not mutate incoming config arrays.

- [ ] **Step 5: Run the model test and verify GREEN**

Run the Task 5 command. Expected: pass.

### Task 6: Reusable Host and Project history UI

**Files:**

- Create: `packages/app/src/screens/settings/security/security-request-history-section.tsx`
- Create: `packages/app/src/screens/settings/security/security-request-history-section.capability-regressions.test.tsx`
- Modify: `packages/app/src/screens/settings/security/host-security-page.tsx`
- Modify: `packages/app/src/projects/permissions/project-call-permissions-editor.tsx`
- Modify: `packages/app/src/screens/project-settings-screen.tsx`

**Interfaces:**

- Consumes: Task 5 hook/model.
- Produces:

```ts
interface SecurityRequestHistorySectionProps {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind: "external_proxy" | "tool_audit";
  onAddRule(action: "allow" | "deny", requestType: SecurityRequestType): Promise<void> | void;
}
```

- [ ] **Step 1: Write failing UI regression tests**

Statically and behaviorally cover both Host sections, both Project sections, Project scoping, capability gate, request-type actions, checkbox selection, select-current-page, batch-delete pending/success/error, refresh, load-more, empty and disconnected states.

- [ ] **Step 2: Run the UI regression test and verify RED**

```bash
npx vitest run packages/app/src/screens/settings/security/security-request-history-section.capability-regressions.test.tsx --bail=1
```

- [ ] **Step 3: Implement the reusable responsive section**

Use React Native primitives and existing `SettingsSection`, `Button`, `Checkbox`/selection controls, and rendered `Alert` feedback. Render Project name only in global scope.

- [ ] **Step 4: Wire Host rule actions**

Append generated drafts to `draft.externalProxy.rules` or `draft.toolAudit.rules`; show a visible duplicate notice and rely on the existing “保存安全策略” button for persistence.

- [ ] **Step 5: Wire Project rule actions**

Pass `serverId` and `projectId` through `ProjectCallPermissionsEditor`, append to the Project draft, and rely on the existing Project save flow.

- [ ] **Step 6: Run related App tests**

```bash
npx vitest run \
  packages/app/src/screens/settings/security/security-request-history-model.test.ts \
  packages/app/src/screens/settings/security/security-request-history-section.capability-regressions.test.tsx \
  packages/app/src/screens/settings/security/host-security-page.capability-regressions.test.tsx \
  packages/app/src/projects/permissions/project-call-permissions-editor.capability-regressions.test.tsx \
  --bail=1
```

Expected: pass.

### Task 7: Documentation, generated validators and final verification

**Files:**

- Modify: `docs/extension-development-standard.md`
- Modify generated protocol validator files through the repository generator.

**Interfaces:**

- Consumes: all prior tasks.
- Produces: complete feature inventory and a repository-valid build.

- [ ] **Step 1: Update the feature inventory**

Document the 30-day request history, redaction boundary, Host/Project scope, batch deletion, exact rule creation, and capability/RPC integration points in the existing security feature section.

- [ ] **Step 2: Run all focused tests once**

Run only the files changed in Tasks 1–6 with `--bail=1`; redirect output if the combined output is large.

- [ ] **Step 3: Build generated declarations and validators**

```bash
npm run build:client
npm run build:server
```

- [ ] **Step 4: Run repository quality gates**

```bash
npm run lint
npm run typecheck
npm run format
npm run format:check
node scripts/check-upstream-file-budget.mjs
node scripts/check-source-overlays.mjs
git diff --check
```

- [ ] **Step 5: Review the complete diff**

Confirm no sensitive fields are persisted, all new shared-file changes are thin integration wiring, no temporary/generated junk is untracked, and the upstream-owned debt does not exceed 264.

- [ ] **Step 6: Commit the implementation**

```bash
git add <all reviewed feature files>
git commit -m "feat(security): add request history controls"
```
