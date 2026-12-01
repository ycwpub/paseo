import { describe, expect, it } from "vitest";
import { evaluateHttpPermissionLayer } from "@getpaseo/protocol/messages";

import {
  createEnabledProjectCallPermissionsDraft,
  createProjectToolAuditRuleDraft,
  projectCallPermissionsDraftToConfig,
  projectCallPermissionsToDraft,
} from "./project-call-permissions-model";

const allowAllRule = {
  action: "allow",
  hosts: [{ type: "glob", value: "*" }],
  enabled: true,
};

describe("Project call permissions editor model", () => {
  it.each(["*.", "＊", "＊.", "example.com.."])(
    "does not broaden the allowlist when saving invalid exact host %s",
    (host) => {
      const rule = {
        id: "allow",
        action: "allow" as const,
        hosts: [{ type: "exact" as const, value: host }],
      };
      const config = projectCallPermissionsDraftToConfig(
        projectCallPermissionsToDraft({
          enabled: true,
          httpRules: [rule],
          externalProxy: { enabled: true, rules: [rule] },
        }),
      );
      expect(config?.httpRules?.[0]?.hosts?.[0]?.value).toBe(host);
      expect(config?.externalProxy?.rules?.[0]?.hosts?.[0]?.value).toBe(host);
      expect(
        evaluateHttpPermissionLayer(
          config?.externalProxy,
          { url: "https://unrelated.example/", method: "GET" },
          "global_external_proxy",
        ).reason,
      ).toBe("allowlist_miss");
    },
  );

  it("canonicalizes exact hosts on save in both HTTP policy sections, preserving patterns", () => {
    const hosts = [
      { type: "exact" as const, value: "API.EXAMPLE.COM." },
      { type: "exact" as const, value: "bücher.example" },
      { type: "exact" as const, value: "[2001:0db8:0:0::1]" },
      { type: "exact" as const, value: "[::ffff:8.8.8.8]" },
      { type: "exact" as const, value: "8.8.8.8" },
      { type: "exact" as const, value: "*" },
      { type: "glob" as const, value: "*.EXAMPLE.COM." },
      { type: "regex" as const, value: "^API\\." },
    ];
    const rule = { id: "host", action: "deny" as const, hosts };
    const config = projectCallPermissionsDraftToConfig(
      projectCallPermissionsToDraft({
        enabled: true,
        httpRules: [rule],
        externalProxy: { enabled: true, rules: [rule] },
      }),
    );
    const expected = [
      { type: "exact", value: "api.example.com" },
      { type: "exact", value: "xn--bcher-kva.example" },
      { type: "exact", value: "[2001:db8::1]" },
      { type: "exact", value: "[::ffff:808:808]" },
      ...hosts.slice(4),
    ];
    expect(config?.httpRules?.[0]?.hosts).toEqual(expected);
    expect(config?.externalProxy?.rules?.[0]?.hosts).toEqual(expected);
    expect(hosts[0]?.value).toBe("API.EXAMPLE.COM.");
  });

  it("keeps an unconfigured legacy Project free of permission fields", () => {
    const draft = projectCallPermissionsToDraft(undefined);

    expect(draft).toMatchObject({
      configured: false,
      enabled: false,
      defaultAction: "deny",
      enforcement: "strict",
    });
    expect(projectCallPermissionsDraftToConfig(draft)).toBeUndefined();
    expect(draft.toolAudit).toMatchObject({
      configured: false,
      enabled: false,
      defaultAction: "deny",
      hookCommand: "",
      hookArgs: "",
      hookTimeoutMs: "5000",
      rules: [],
    });
    expect(draft.externalProxy).toMatchObject({
      configured: false,
      enabled: false,
      rules: [allowAllRule],
    });
  });

  it("saves the wildcard on first enable and preserves a cleared allowlist", () => {
    const draft = createEnabledProjectCallPermissionsDraft();
    draft.externalProxy = { ...draft.externalProxy, configured: true, enabled: true };
    expect(projectCallPermissionsDraftToConfig(draft)?.externalProxy).toMatchObject({
      enabled: true,
      rules: [allowAllRule],
    });

    const cleared = projectCallPermissionsToDraft({ externalProxy: { enabled: true, rules: [] } });
    expect(projectCallPermissionsDraftToConfig(cleared)?.externalProxy).toEqual({
      enabled: true,
      rules: [],
    });
  });

  it("round-trips the independent Project external proxy policy", () => {
    const draft = projectCallPermissionsToDraft({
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
    });

    expect(projectCallPermissionsDraftToConfig(draft)?.externalProxy).toEqual({
      enabled: true,
      rules: [
        {
          id: "allow-api",
          action: "allow",
          hosts: [{ type: "exact", value: "api.example.com" }],
          enabled: true,
        },
      ],
    });
  });

  it("preserves legacy RPC fields while editing new security sections", () => {
    const draft = projectCallPermissionsToDraft({
      enabled: true,
      defaultAction: "deny",
      rpcRules: [
        {
          id: "legacy-rpc",
          action: "deny",
          target: { type: "exact", value: "mcp:paseo/delete_agent" },
        },
      ],
    });
    draft.externalProxy = { configured: true, enabled: false, rules: [] };

    expect(projectCallPermissionsDraftToConfig(draft)).toMatchObject({
      enabled: true,
      defaultAction: "deny",
      rpcRules: [{ id: "legacy-rpc" }],
      externalProxy: { enabled: false, rules: [] },
    });
  });

  it("round-trips tool audit hook and black/white list rows", () => {
    const draft = projectCallPermissionsToDraft({
      toolAudit: {
        enabled: true,
        defaultAction: "deny",
        hook: {
          command: "/usr/local/bin/audit-tool",
          args: ["--mode", "strict"],
          timeoutMs: 8_000,
        },
        rules: [
          {
            id: "allow-read",
            action: "allow",
            providers: ["claude", "codex"],
            tool: { type: "prefix", value: "Read" },
          },
        ],
      },
    });

    expect(projectCallPermissionsDraftToConfig(draft)?.toolAudit).toEqual({
      enabled: true,
      defaultAction: "deny",
      hook: {
        command: "/usr/local/bin/audit-tool",
        args: ["--mode", "strict"],
        timeoutMs: 8_000,
      },
      rules: [
        {
          id: "allow-read",
          action: "allow",
          tool: { type: "prefix", value: "Read" },
          enabled: true,
        },
      ],
    });
  });

  it("round-trips strict and loose command matching modes", () => {
    const draft = projectCallPermissionsToDraft({
      toolAudit: {
        enabled: true,
        rules: [
          {
            id: "allow-ledger",
            action: "allow",
            tool: { type: "exact", value: "Bash" },
            parameters: { type: "prefix", value: "bytedcli api-test" },
          },
        ],
      },
    });

    expect(draft.toolAudit.rules[0]?.commandMatchMode).toBe("loose");
    expect(projectCallPermissionsDraftToConfig(draft)?.toolAudit?.rules?.[0]).toMatchObject({
      parameters: { type: "prefix", value: "bytedcli api-test" },
    });
    expect(createProjectToolAuditRuleDraft().commandMatchMode).toBeUndefined();
  });

  it("defaults a newly enabled policy to strict default-deny", () => {
    expect(createEnabledProjectCallPermissionsDraft()).toMatchObject({
      configured: true,
      enabled: true,
      defaultAction: "deny",
      enforcement: "strict",
      rpcRules: [],
      httpRules: [],
    });
  });

  it("round-trips RPC and HTTP rule rows into Project config", () => {
    const draft = projectCallPermissionsToDraft({
      enabled: true,
      defaultAction: "deny",
      enforcement: "managed",
      rpcRules: [
        {
          id: "allow-read",
          action: "allow",
          target: { type: "prefix", value: "mcp:paseo/read_" },
        },
      ],
      httpRules: [
        {
          id: "allow-api",
          action: "allow",
          protocols: ["https"],
          hosts: [{ type: "exact", value: "api.example.com" }],
          methods: ["GET"],
          path: { type: "prefix", value: "/v1/" },
        },
      ],
    });

    expect(projectCallPermissionsDraftToConfig(draft)).toEqual({
      enabled: true,
      defaultAction: "deny",
      enforcement: "managed",
      rpcRules: [
        {
          id: "allow-read",
          action: "allow",
          target: { type: "prefix", value: "mcp:paseo/read_" },
          enabled: true,
        },
      ],
      httpRules: [
        {
          id: "allow-api",
          action: "allow",
          protocols: ["https"],
          hosts: [{ type: "exact", value: "api.example.com" }],
          methods: ["GET"],
          path: { type: "prefix", value: "/v1/" },
          enabled: true,
        },
      ],
    });
  });
});
