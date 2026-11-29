import { describe, expect, it } from "vitest";

import {
  ProjectCallPermissionsSchema,
  combinePermissionLayers,
  evaluateHttpPermissionLayer,
  evaluateProjectCallPermission,
  evaluateProjectToolAuditPermission,
  evaluateToolPermissionLayer,
} from "./project-call-permissions.js";

describe("Project call permissions", () => {
  it.each(["global_external_proxy", "project_external_proxy"] as const)(
    "defaults omitted rules to allow-all but preserves an empty allowlist in %s",
    (layer) => {
      const request = { url: "https://example.com/reports", method: "GET" };
      expect(evaluateHttpPermissionLayer({ enabled: true }, request, layer)).toMatchObject({
        status: "allowed",
        reason: "matched_allow",
      });
      expect(
        evaluateHttpPermissionLayer({ enabled: true, rules: [] }, request, layer),
      ).toMatchObject({ status: "denied", reason: "allowlist_miss" });
    },
  );

  it("treats disabled layers as neutral and empty allowlists as deny-all", () => {
    expect(
      evaluateHttpPermissionLayer(
        { enabled: false, rules: [{ id: "deny", action: "deny", hosts: [] }] },
        { url: "https://example.com/", method: "GET" },
        "global_external_proxy",
      ),
    ).toMatchObject({ status: "neutral" });
    expect(
      evaluateToolPermissionLayer(
        { enabled: true, rules: [] },
        { provider: "codex", toolName: "exec_command" },
        "global_tool_audit",
      ),
    ).toMatchObject({ status: "denied", reason: "allowlist_miss" });
  });

  it("rejects when any layer denylist matches", () => {
    const result = combinePermissionLayers([
      evaluateHttpPermissionLayer(
        {
          enabled: true,
          rules: [
            {
              id: "global-deny",
              action: "deny",
              hosts: [{ type: "exact", value: "blocked.example.com" }],
            },
          ],
        },
        { url: "https://blocked.example.com/", method: "GET" },
        "global_external_proxy",
      ),
      evaluateHttpPermissionLayer(
        { enabled: true, rules: [] },
        { url: "https://blocked.example.com/", method: "GET" },
        "project_external_proxy",
      ),
    ]);

    expect(result).toMatchObject({
      allowed: false,
      reason: "matched_deny",
      deniedLayer: "global_external_proxy",
      matchedRuleId: "global-deny",
    });
  });

  it("requires every non-empty allowlist layer to match", () => {
    const request = { provider: "codex", toolName: "exec_command" };
    const result = combinePermissionLayers([
      evaluateToolPermissionLayer(
        {
          enabled: true,
          rules: [
            {
              id: "global-allow",
              action: "allow",
              providers: ["codex"],
              tool: { type: "exact", value: "exec_command" },
            },
          ],
        },
        request,
        "global_tool_audit",
      ),
      evaluateToolPermissionLayer(
        {
          enabled: true,
          rules: [
            {
              id: "project-allow-read",
              action: "allow",
              providers: ["codex"],
              tool: { type: "exact", value: "read_file" },
            },
          ],
        },
        request,
        "project_tool_audit",
      ),
    ]);

    expect(result).toMatchObject({
      allowed: false,
      reason: "allowlist_miss",
      deniedLayer: "project_tool_audit",
    });
  });

  it("accepts the new Project external proxy policy while preserving legacy fields", () => {
    expect(
      ProjectCallPermissionsSchema.parse({
        enabled: true,
        rpcRules: [
          {
            id: "legacy-rpc",
            action: "deny",
            target: { type: "exact", value: "mcp:paseo/delete_agent" },
          },
        ],
        externalProxy: {
          enabled: true,
          rules: [
            {
              id: "allow-api",
              action: "allow",
              hosts: [{ type: "exact", value: "api.example.com" }],
            },
          ],
        },
      }),
    ).toMatchObject({
      enabled: true,
      externalProxy: { enabled: true },
      rpcRules: [{ id: "legacy-rpc" }],
    });
  });

  it("keeps Projects without a policy compatible", () => {
    expect(
      evaluateProjectCallPermission(undefined, {
        kind: "rpc",
        target: "mcp:paseo/create_agent",
      }),
    ).toEqual({
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
      enforcement: "managed",
    });
  });

  it("keeps tool calls compatible when tool auditing is not enabled", () => {
    expect(
      evaluateProjectToolAuditPermission(undefined, {
        provider: "codex",
        toolName: "exec_command",
      }),
    ).toEqual({
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
    });
  });

  it("applies tool deny rules before matching allow rules", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        defaultAction: "deny",
        rules: [
          {
            id: "allow-codex-shell",
            action: "allow",
            providers: ["codex"],
            tool: { type: "glob", value: "*command*" },
          },
          {
            id: "deny-rm",
            action: "deny",
            providers: ["codex"],
            tool: { type: "regex", value: "^(exec_command|shell)$" },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "codex",
        toolName: "exec_command",
      }),
    ).toEqual({
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-rm",
    });
  });

  it("matches tool rules by tool name without restricting Provider", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        defaultAction: "deny",
        rules: [
          {
            id: "allow-claude-read",
            action: "allow",
            providers: ["claude"],
            tool: { type: "prefix", value: "Read" },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "claude",
        toolName: "Read",
      }),
    ).toMatchObject({ allowed: true, reason: "matched_allow" });
    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Read",
      }),
    ).toMatchObject({ allowed: true, reason: "matched_allow" });
  });

  it("treats an empty allowlist as deny-all and * as allow-all", () => {
    expect(
      evaluateHttpPermissionLayer(
        { enabled: true, rules: [] },
        { url: "https://example.com/api", method: "GET" },
        "global_external_proxy",
      ),
    ).toMatchObject({ status: "denied", reason: "allowlist_miss" });
    expect(
      evaluateToolPermissionLayer(
        {
          enabled: true,
          rules: [{ id: "all", action: "allow", tool: { type: "exact", value: "*" } }],
        },
        { provider: "codex", toolName: "exec_command" },
        "global_tool_audit",
      ),
    ).toMatchObject({ status: "allowed", reason: "matched_allow" });
    expect(
      evaluateToolPermissionLayer(
        {
          enabled: true,
          rules: [{ id: "all", action: "deny", tool: { type: "exact", value: "*" } }],
        },
        { provider: "codex", toolName: "exec_command" },
        "global_tool_audit",
      ),
    ).toMatchObject({ status: "denied", reason: "matched_deny" });
  });

  it("matches tool parameters independently from the tool name", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        rules: [
          {
            id: "allow-status",
            action: "allow",
            tool: { type: "exact", value: "exec_command" },
            parameters: { type: "exact", value: "git status" },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "codex",
        toolName: "exec_command",
        parameters: "git status",
      }),
    ).toMatchObject({ allowed: true, reason: "matched_allow" });
    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "codex",
        toolName: "exec_command",
        parameters: "git diff",
      }),
    ).toMatchObject({ allowed: false, reason: "default_deny" });
  });

  it("strict command matching ignores option order but rejects extra arguments", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        rules: [
          {
            id: "allow-ledger-query",
            action: "allow",
            tool: { type: "exact", value: "Bash" },
            parameters: {
              type: "exact",
              value:
                "bytedcli api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
            },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Bash",
        parameters:
          "bytedcli api-test gen-request --function-name MGetLedgerByLedgerId --psm life.settle.ledger_center",
      }),
    ).toMatchObject({ allowed: true, reason: "matched_allow" });
    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Bash",
        parameters:
          "bytedcli -no-auto-upgrade api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
      }),
    ).toMatchObject({ allowed: false, reason: "default_deny" });
  });

  it("strict command matching keeps option names bound to their values", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        rules: [
          {
            id: "allow-ledger-query",
            action: "allow",
            tool: { type: "exact", value: "Bash" },
            parameters: {
              type: "exact",
              value:
                "bytedcli api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
            },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Bash",
        parameters:
          "bytedcli api-test gen-request --psm MGetLedgerByLedgerId --function-name life.settle.ledger_center",
      }),
    ).toMatchObject({ allowed: false, reason: "default_deny" });
  });

  it("loose command matching allows additional arguments", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        rules: [
          {
            id: "allow-ledger-query",
            action: "allow",
            tool: { type: "exact", value: "Bash" },
            parameters: {
              type: "prefix",
              value:
                "bytedcli api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
            },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Bash",
        parameters:
          "bytedcli -no-auto-upgrade api-test gen-request --function-name MGetLedgerByLedgerId --psm life.settle.ledger_center",
      }),
    ).toMatchObject({ allowed: true, reason: "matched_allow" });
  });

  it("loose executable-level rules match every command from that executable only", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      toolAudit: {
        enabled: true,
        rules: [
          {
            id: "allow-bytedcli",
            action: "allow",
            tool: { type: "exact", value: "Bash" },
            parameters: { type: "prefix", value: "bytedcli" },
          },
        ],
      },
    });

    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Bash",
        parameters: "bytedcli api-test gen-request --psm life.settle.ledger_center",
      }),
    ).toMatchObject({ allowed: true, reason: "matched_allow" });
    expect(
      evaluateProjectToolAuditPermission(policy.toolAudit, {
        provider: "traecli",
        toolName: "Bash",
        parameters: "bytedcli-internal api-test gen-request",
      }),
    ).toMatchObject({ allowed: false, reason: "default_deny" });
  });

  it("validates hook timeout and regular expressions", () => {
    expect(() =>
      ProjectCallPermissionsSchema.parse({
        toolAudit: {
          enabled: true,
          hook: { command: "/usr/local/bin/review-tool", timeoutMs: 30_001 },
        },
      }),
    ).toThrow();
    expect(() =>
      ProjectCallPermissionsSchema.parse({
        toolAudit: {
          enabled: true,
          rules: [
            {
              id: "broken",
              action: "deny",
              tool: { type: "regex", value: "[" },
            },
          ],
        },
      }),
    ).toThrow();
  });

  it("uses deny precedence even when an allow rule also matches", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      enabled: true,
      defaultAction: "deny",
      rpcRules: [
        {
          id: "allow-paseo",
          action: "allow",
          target: { type: "prefix", value: "mcp:paseo/" },
        },
        {
          id: "deny-delete",
          action: "deny",
          target: { type: "glob", value: "mcp:paseo/delete_*" },
        },
      ],
    });

    expect(
      evaluateProjectCallPermission(policy, {
        kind: "rpc",
        target: "mcp:paseo/delete_agent",
      }),
    ).toEqual({
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-delete",
      enforcement: "managed",
    });
  });

  it("supports exact, prefix, glob, and regular-expression RPC targets", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      enabled: true,
      defaultAction: "deny",
      rpcRules: [
        {
          id: "exact",
          action: "allow",
          target: { type: "exact", value: "mcp:alpha/read" },
        },
        {
          id: "prefix",
          action: "allow",
          target: { type: "prefix", value: "plugin-rpc:calendar/" },
        },
        {
          id: "glob",
          action: "allow",
          target: { type: "glob", value: "workflow:daily-*/run" },
        },
        {
          id: "regex",
          action: "allow",
          target: { type: "regex", value: "^paseo-rpc:channel\\.lark\\.[^.]+\\.request$" },
        },
      ],
    });

    for (const target of [
      "mcp:alpha/read",
      "plugin-rpc:calendar/create",
      "workflow:daily-settlement/run",
      "paseo-rpc:channel.lark.scan.request",
    ]) {
      expect(evaluateProjectCallPermission(policy, { kind: "rpc", target }).allowed).toBe(true);
    }
    expect(
      evaluateProjectCallPermission(policy, {
        kind: "rpc",
        target: "mcp:alpha/write",
      }),
    ).toMatchObject({ allowed: false, reason: "default_deny" });
  });

  it("matches HTTP protocol, host, port, method, and path together", () => {
    const policy = ProjectCallPermissionsSchema.parse({
      enabled: true,
      defaultAction: "deny",
      enforcement: "strict",
      httpRules: [
        {
          id: "allow-bamboo-read",
          action: "allow",
          protocols: ["https"],
          hosts: [{ type: "glob", value: "*.bytedance.net" }],
          ports: [443],
          methods: ["GET"],
          path: { type: "prefix", value: "/api/bamboo/" },
        },
      ],
    });

    expect(
      evaluateProjectCallPermission(policy, {
        kind: "http",
        url: "https://quality.bytedance.net/api/bamboo/results?id=1",
        method: "GET",
      }),
    ).toEqual({
      allowed: true,
      reason: "matched_allow",
      matchedRuleId: "allow-bamboo-read",
      enforcement: "strict",
    });
    expect(
      evaluateProjectCallPermission(policy, {
        kind: "http",
        url: "https://quality.bytedance.net/api/bamboo/results",
        method: "POST",
      }),
    ).toMatchObject({ allowed: false, reason: "default_deny" });
  });
});
