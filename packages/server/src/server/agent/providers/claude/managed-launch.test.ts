import { describe, expect, test, vi } from "vitest";
import { PROJECT_NETWORK_ENV } from "../../../../utils/project-network-process.js";
import { managedClaudeEnvironment } from "./managed-launch.js";
import type { ManagedModelLease } from "../../../project-call-permissions/managed-model-gateway.js";

vi.mock("../../../../utils/spawn.js", () => ({
  execCommand: vi.fn(async () => ({ stdout: "2.1.260 (Claude Code)", stderr: "" })),
}));

describe("managed Claude task credentials", () => {
  test("keeps the isolated Lark profile and credential masks without inheriting host secrets", async () => {
    const env = await managedClaudeEnvironment({
      executable: "/claude",
      cwd: "/repo",
      stateDir: "/state",
      launchEnv: {
        [PROJECT_NETWORK_ENV.enabled]: "1",
        [PROJECT_NETWORK_ENV.proxyPort]: "12345",
        LARKSUITE_CLI_CONFIG_DIR: "/private/bot-profile",
        LARKSUITE_CLI_PROFILE: "cli_task",
        LARKSUITE_CLI_APP_ID: "",
        LARKSUITE_CLI_APP_SECRET: "",
        LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "",
        FEISHU_APP_SECRET: "host-secret",
      },
      lease: { baseUrl: "http://127.0.0.1:12345", key: "model-key" } as ManagedModelLease,
    });
    expect(env.LARKSUITE_CLI_CONFIG_DIR).toBe("/private/bot-profile");
    expect(env.LARKSUITE_CLI_PROFILE).toBe("cli_task");
    expect(env.LARKSUITE_CLI_APP_SECRET).toBe("");
    expect(env.FEISHU_APP_SECRET).toBe("");
    expect(env.LARK_CLI_APP_ID).toBe("");
    expect(env.LARKSUITE_CLI_DEFAULT_AS).toBe("bot");
    expect(env.LARKSUITE_CLI_STRICT_MODE).toBe("off");
    expect(env.PATH).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
  });
});
