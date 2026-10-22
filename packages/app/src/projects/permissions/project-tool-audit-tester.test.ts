import { describe, expect, it } from "vitest";
import { projectToolAuditToDraft } from "./project-call-permissions-model";
import { testProjectToolAuditRules } from "./project-tool-audit-tester";

describe("project tool audit rule tester", () => {
  it("reports the matching whitelist rule for an order-insensitive strict command", () => {
    const draft = projectToolAuditToDraft({
      enabled: true,
      rules: [
        {
          id: "allow-ledger",
          action: "allow",
          providers: ["traecli"],
          tool: { type: "exact", value: "Bash" },
          parameters: {
            type: "exact",
            value:
              "bytedcli api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
          },
        },
      ],
    });

    expect(
      testProjectToolAuditRules(draft, {
        provider: "traecli",
        toolName: "Bash",
        command:
          "bytedcli api-test gen-request --function-name MGetLedgerByLedgerId --psm life.settle.ledger_center",
      }),
    ).toEqual({
      outcome: "matched_allow",
      allowed: true,
      matchedRuleId: "allow-ledger",
      message: "命中白名单规则 allow-ledger，允许调用",
    });
  });

  it("reports blacklist precedence and an unmatched command", () => {
    const draft = projectToolAuditToDraft({
      enabled: true,
      rules: [
        {
          id: "allow-bytedcli",
          action: "allow",
          tool: { type: "exact", value: "Bash" },
          parameters: { type: "prefix", value: "bytedcli" },
        },
        {
          id: "deny-delete",
          action: "deny",
          tool: { type: "exact", value: "Bash" },
          parameters: { type: "exact", value: "bytedcli resource delete" },
        },
      ],
    });

    expect(
      testProjectToolAuditRules(draft, {
        provider: "traecli",
        toolName: "Bash",
        command: "bytedcli resource delete",
      }),
    ).toMatchObject({
      outcome: "matched_deny",
      allowed: false,
      matchedRuleId: "deny-delete",
    });
    expect(
      testProjectToolAuditRules(draft, {
        provider: "traecli",
        toolName: "Read",
        command: "cat README.md",
      }),
    ).toEqual({
      outcome: "not_matched",
      allowed: false,
      matchedRuleId: null,
      message: "没有命中白名单或黑名单规则",
    });
  });
});
