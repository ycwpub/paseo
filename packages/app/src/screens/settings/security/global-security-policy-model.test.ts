import { describe, expect, it } from "vitest";
import { createMutableDaemonConfig } from "@/test-utils/mutable-daemon-config";
import {
  globalSecurityConfigToDraft,
  globalSecurityDraftToPatch,
} from "./global-security-policy-model";

describe("global security policy model", () => {
  it("round-trips global external proxy and tool audit policies", () => {
    const draft = globalSecurityConfigToDraft(
      createMutableDaemonConfig({
        externalProxy: {
          enabled: true,
          captureHttpsPaths: false,
          rules: [
            {
              id: "allow-api",
              action: "allow",
              hosts: [{ type: "exact", value: "api.example.com" }],
            },
          ],
        },
        toolAudit: {
          enabled: true,
          rules: [
            {
              id: "deny-shell",
              action: "deny",
              providers: ["codex"],
              tool: { type: "exact", value: "exec_command" },
            },
          ],
          hook: { command: "/usr/local/bin/review", timeoutMs: 5_000 },
        },
      }),
    );

    expect(globalSecurityDraftToPatch(draft, true, true)).toMatchObject({
      externalProxy: {
        enabled: true,
        captureHttpsPaths: false,
        httpsControlLevel: "weak",
        rules: [{ id: "allow-api" }],
      },
      toolAudit: {
        enabled: true,
        rules: [{ id: "deny-shell" }],
        hook: { command: "/usr/local/bin/review" },
      },
    });
  });
});
