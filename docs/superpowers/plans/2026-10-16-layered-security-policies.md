# Layered Security Policies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Host security page and enforce global plus Project external-proxy and tool-audit policies with deny-any and allow-every-layer semantics.

**Architecture:** A protocol-owned pure policy combiner evaluates independent global and Project layers. The Debian proxy boundary evaluates two HTTP layers, while provider `PreToolUse` boundaries evaluate two tool layers and then run global and Project hooks in order. Mutable daemon config owns global policy; `paseo.json` owns Project policy.

**Tech Stack:** TypeScript, Zod, React Native/Expo, Node.js child processes and HTTP proxy, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-16-layered-security-policies-design.md`

## Global Constraints

- Disabled layers are neutral and must not block.
- Any matching deny rule blocks.
- Every enabled applicable layer with at least one allow rule must match one allow rule.
- An enabled layer with no allow rules applies deny rules only.
- Global external proxy is effective only on Debian.
- New protocol and config fields are optional.
- Default UI copy is Simplified Chinese on `feature_paseo`.
- Run only targeted Vitest files locally.

---

### Task 1: Protocol schemas and pure layered evaluator

**Files:**

- Modify: `packages/protocol/src/project-call-permissions.ts`
- Modify: `packages/protocol/src/project-call-permissions.capability-regressions.test.ts`
- Modify: `packages/protocol/src/messages.ts`
- Modify: `packages/protocol/src/messages.capability-regressions.test.ts`

**Interfaces:**

- Produces `ProjectExternalProxyPolicySchema`.
- Produces `LayeredPermissionDecision` and `combinePermissionLayers()`.
- Extends `MutableDaemonConfig.externalProxy` and adds `MutableDaemonConfig.toolAudit`.

- [ ] Write failing tests for disabled neutral layers, deny precedence, empty allowlists, cross-layer allowlist AND, and schema compatibility.
- [ ] Run:
      `npx vitest run packages/protocol/src/project-call-permissions.capability-regressions.test.ts packages/protocol/src/messages.capability-regressions.test.ts --bail=1`
      and confirm the new assertions fail.
- [ ] Implement schemas and a pure evaluator that returns `{ allowed, reason, deniedLayer, matchedRuleId, layers }`.
- [ ] Re-run the two protocol test files and confirm they pass.

### Task 2: Mutable daemon persistence for global security

**Files:**

- Modify: `packages/server/src/server/persisted-config.ts`
- Modify: `packages/server/src/server/daemon-config-store.ts`
- Modify: `packages/server/src/server/daemon-config-store.capability-regressions.test.ts`
- Modify: `packages/app/src/data/daemon-config-normalization.ts`
- Modify: `packages/app/src/test-utils/mutable-daemon-config.ts`

**Interfaces:**

- Consumes global policy schemas from Task 1.
- Produces live patches for `externalProxy.rules` and `toolAudit`.

- [ ] Add failing persistence tests proving rules and hooks round-trip and non-Debian only rejects `externalProxy.enabled=true`, not tool-audit edits.
- [ ] Run the daemon-config focused test.
- [ ] Extend supported/reloadable paths, patch compaction, persisted merge, normalization, and test fixtures.
- [ ] Re-run the focused test.

### Task 3: Global and Project HTTP policy composition

**Files:**

- Modify: `packages/server/src/server/project-call-permissions/project-call-authorizer.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-call-authorizer.capability-regressions.test.ts`
- Modify: `packages/server/src/server/bootstrap.ts`

**Interfaces:**

- Consumes `readGlobalExternalProxyPolicy(): policy`.
- Produces layered denial details for proxy and managed HTTP clients.

- [ ] Add failing tests for global-off bypass, global deny, Project deny, global allow miss, Project allow miss, and both allow matches.
- [ ] Run the authorizer focused test.
- [ ] Read daemon config on every authorization and combine global plus effective Project HTTP layers.
- [ ] Preserve legacy Project HTTP evaluation when `permissions.externalProxy` is absent.
- [ ] Re-run the authorizer test.

### Task 4: Global and Project tool policy composition

**Files:**

- Modify: `packages/server/src/server/project-call-permissions/project-tool-auditor.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-tool-auditor.test.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-tool-audit-bridge.ts`
- Modify: `packages/server/src/server/project-call-permissions/project-tool-audit-bridge.test.ts`
- Modify: `packages/server/src/server/agent/agent-manager.ts`
- Modify: `packages/server/src/server/bootstrap.ts`

**Interfaces:**

- Consumes global and optional Project tool policies.
- Produces one runtime auditor for all Agents, including Agents without a Project.

- [ ] Add failing tests for global-only Agents, deny in either layer, allowlist AND, and global-then-Project Hook ordering.
- [ ] Run auditor and bridge focused tests.
- [ ] Make the bridge read current persisted daemon config and optional Project config per call.
- [ ] Run static checks before hooks; run both configured hooks in order and fail closed.
- [ ] Create launch context for every Agent when global auditing may apply.
- [ ] Re-run auditor, bridge, AgentManager, and Claude/Codex/Trae focused tests.

### Task 5: Host security route and global editors

**Files:**

- Create: `packages/app/src/screens/settings/security/host-security-page.tsx`
- Create: `packages/app/src/screens/settings/security/global-security-policy-model.ts`
- Create: `packages/app/src/screens/settings/security/global-security-policy-model.test.ts`
- Modify: `packages/app/src/screens/settings-screen.tsx`
- Modify: `packages/app/src/screens/settings/host-page.tsx`
- Modify: `packages/app/src/utils/host-routes.ts`
- Modify: `packages/app/src/utils/host-feature-routes.ts`
- Modify: `packages/app/src/i18n/resources/zh-CN.ts`
- Modify: `packages/app/src/i18n/resources/en.ts`
- Modify: relevant route/feature-parity tests

**Interfaces:**

- Consumes mutable daemon global policies.
- Produces Host route `/settings/hosts/:serverId/security`.

- [ ] Add failing route tests proving “安全” is reachable and the connections page no longer owns external proxy.
- [ ] Add failing model tests for config/draft round trips.
- [ ] Implement the new Host security page with Debian-gated external proxy and cross-platform tool audit.
- [ ] Remove `ExternalProxyCard` from `HostConnectionsPage`.
- [ ] Re-run route and model tests.

### Task 6: Project security editor and legacy preservation

**Files:**

- Modify: `packages/protocol/src/project-call-permissions.ts`
- Modify: `packages/app/src/projects/permissions/project-call-permissions-model.ts`
- Modify: `packages/app/src/projects/permissions/project-call-permissions-model.capability-regressions.test.ts`
- Modify: `packages/app/src/projects/permissions/project-call-permissions-editor.tsx`
- Modify: `packages/app/src/projects/permissions/project-tool-audit-editor.tsx`
- Modify: `packages/app/src/screens/project-settings-screen.tsx`

**Interfaces:**

- Produces Project `externalProxy` and `toolAudit` drafts.
- Preserves legacy RPC/MCP fields untouched in base config.

- [ ] Add failing model tests for independent switches, empty allowlists, and legacy-field preservation.
- [ ] Run focused Project permission UI/model tests.
- [ ] Replace the generic permission switch/default-action/RPC UI with Project external proxy and tool audit sections.
- [ ] Gate only Project external proxy editing by Debian plus global external proxy.
- [ ] Re-run focused tests.

### Task 7: Documentation and verification

**Files:**

- Modify: `docs/product-extensions/project-call-permissions.md`
- Modify: `docs/extension-development-standard.md`
- Modify: any generated validator output produced by protocol scripts.

- [ ] Update the source-of-truth docs with the four-layer truth table and Host security route.
- [ ] Run every changed focused Vitest file with `--bail=1`.
- [ ] Run `npm run lint`, `npm run typecheck`, `npm run format`, `npm run format:check`.
- [ ] Run `node scripts/check-upstream-file-budget.mjs`, `node scripts/check-source-overlays.mjs`, and `git diff --check`.
- [ ] Build the required deliverable if requested, review `git status` and the full diff, then commit all changes.
