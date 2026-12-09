import pino from "pino";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { LarkChannelService } from "./lark-channel-service.js";
import {
  LarkBotApplicationService,
  type LarkAppRegistrar,
} from "./lark-bot-application-service.js";
import {
  buildLarkBotApplicationAddons,
  buildLarkBotApplicationRequirements,
} from "./lark-bot-capability-requirements.js";
import { LarkBotPermissionVerificationError } from "./lark-bot-permission-verifier.js";
import type { LarkBotPermissionBinding } from "./lark-bot-permission-binding.js";

const verifyBotApplicationPermissions = vi.fn(async (_appId: string, botId: string) => ({
  botId,
  credentialFingerprint: "verified-credentials",
}));
const assertBotApplicationPermissionBinding = vi.fn();

async function waitForTerminalState(service: LarkBotApplicationService, id: string) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const application = service.get(id);
    if (application?.status === "completed" || application?.status === "failed") {
      return application;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("application did not finish");
}

describe("LarkBotApplicationService", () => {
  beforeEach(() => vi.clearAllMocks());
  test("registers, persists, and starts a Feishu bot without exposing its secret", async () => {
    const configure = vi.fn().mockResolvedValue({
      activeBotId: "bot-1",
      bots: [{ id: "bot-1", connectionStatus: "connected", error: null }],
    });
    const testConnection = vi.fn();
    const registrar: LarkAppRegistrar = {
      register: vi.fn(async ({ onQRCodeReady }) => {
        onQRCodeReady({ url: "https://accounts.feishu.cn/device", expireIn: 600 });
        return {
          client_id: "cli_test",
          client_secret: "very-secret-value-that-must-not-leak",
          user_info: { tenant_brand: "feishu" },
        };
      }),
    };
    const service = new LarkBotApplicationService({
      channelService: {
        configure,
        testConnection,
        verifyBotApplicationPermissions,
        assertBotApplicationPermissionBinding,
      } as unknown as LarkChannelService,
      registrar,
      logger: pino({ enabled: false }),
    });

    const started = service.start("My Paseo Bot");
    const completed = await waitForTerminalState(service, started.id);

    expect(completed).toMatchObject({
      status: "completed",
      appId: "cli_test",
      botId: "bot-1",
      domain: "feishu",
    });
    expect(JSON.stringify(completed)).not.toContain("very-secret");
    expect(registrar.register).toHaveBeenCalledWith(
      expect.objectContaining({
        addons: buildLarkBotApplicationAddons(),
        createOnly: true,
      }),
    );
    expect(configure).toHaveBeenCalledWith({
      createNew: true,
      name: "My Paseo Bot",
      appId: "cli_test",
      appSecret: "very-secret-value-that-must-not-leak",
      domain: "feishu",
    });
    expect(testConnection).not.toHaveBeenCalled();
    expect(verifyBotApplicationPermissions).toHaveBeenCalledWith(
      "cli_test",
      "bot-1",
      buildLarkBotApplicationRequirements(),
    );
    expect(completed.requirements).toEqual(buildLarkBotApplicationRequirements());
  });

  test("uses the actual Feishu bot name when no custom name is provided", async () => {
    const configure = vi
      .fn()
      .mockResolvedValueOnce({
        activeBotId: "bot-1",
        bots: [{ id: "bot-1", connectionStatus: "disabled", error: null, bot: null }],
      })
      .mockResolvedValueOnce({
        activeBotId: "bot-1",
        bots: [
          {
            id: "bot-1",
            name: "飞书中的机器人名称",
            connectionStatus: "disabled",
            error: null,
            bot: { name: "飞书中的机器人名称" },
          },
        ],
      });
    const testConnection = vi.fn().mockResolvedValue({
      activeBotId: "bot-1",
      bots: [
        {
          id: "bot-1",
          connectionStatus: "disabled",
          error: null,
          bot: { name: "飞书中的机器人名称" },
        },
      ],
    });
    const registrar: LarkAppRegistrar = {
      register: vi.fn(async () => ({
        client_id: "cli_test",
        client_secret: "secret",
        user_info: { tenant_brand: "feishu" },
      })),
    };
    const service = new LarkBotApplicationService({
      channelService: {
        configure,
        testConnection,
        verifyBotApplicationPermissions,
        assertBotApplicationPermissionBinding,
      } as unknown as LarkChannelService,
      registrar,
      logger: pino({ enabled: false }),
    });

    const started = service.start();
    const completed = await waitForTerminalState(service, started.id);

    expect(completed).toMatchObject({
      status: "completed",
      botId: "bot-1",
    });
    expect(configure).toHaveBeenNthCalledWith(1, {
      createNew: true,
      appId: "cli_test",
      appSecret: "secret",
      domain: "feishu",
    });
    expect(testConnection).toHaveBeenCalledWith("bot-1");
    expect(configure).toHaveBeenNthCalledWith(
      2,
      {
        botId: "bot-1",
        name: "飞书中的机器人名称",
      },
      "verified-credentials",
    );
  });

  test("updates an existing bot application without replacing its stored credentials", async () => {
    const configure = vi.fn();
    const registrar: LarkAppRegistrar = {
      register: vi.fn(async ({ onQRCodeReady }) => {
        onQRCodeReady({ url: "https://accounts.feishu.cn/device/update", expireIn: 600 });
        return {
          client_id: "cli_existing",
          user_info: { tenant_brand: "feishu" },
        };
      }),
    };
    const service = new LarkBotApplicationService({
      channelService: {
        configure,
        verifyBotApplicationPermissions,
        assertBotApplicationPermissionBinding,
      } as unknown as LarkChannelService,
      registrar,
      logger: pino({ enabled: false }),
    });

    const started = service.start({ appId: "cli_existing", botId: "bot-existing" });
    const completed = await waitForTerminalState(service, started.id);

    expect(completed).toMatchObject({
      status: "completed",
      appId: "cli_existing",
      botId: "bot-existing",
      message: "机器人获批权限已核验，群消息长连接已重启",
    });
    expect(registrar.register).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "cli_existing",
        addons: buildLarkBotApplicationAddons(),
        createOnly: false,
      }),
    );
    expect(configure).toHaveBeenCalledWith({ botId: "bot-existing" }, "verified-credentials");
  });

  test("preserves newly saved credentials when permission verification fails", async () => {
    const configure = vi.fn().mockResolvedValue({
      activeBotId: "bot-new",
      bots: [{ id: "bot-new", connectionStatus: "connected", error: null }],
    });
    const verifyPermissions = vi.fn(async () => {
      expect(configure).toHaveBeenCalledOnce();
      throw new LarkBotPermissionVerificationError({
        tenantScopes: ["im:message.group_at_msg.include_bot:readonly"],
        userScopes: ["im:chat:read"],
      });
    });
    const service = new LarkBotApplicationService({
      channelService: { configure } as unknown as LarkChannelService,
      registrar: {
        register: vi.fn(async () => ({ client_id: "cli_new", client_secret: "secret" })),
      },
      verifyPermissions,
      logger: pino({ enabled: false }),
    });
    const failed = await waitForTerminalState(service, service.start("New bot").id);
    expect(failed).toMatchObject({ status: "failed", appId: "cli_new", botId: "bot-new" });
    expect(failed.error).toContain("im:message.group_at_msg.include_bot:readonly");
    expect(failed.error).toContain("用户身份");
    expect(configure).toHaveBeenCalledOnce();
  });

  test("does not restart or rewrite an existing bot when verification fails", async () => {
    const configure = vi.fn();
    const service = new LarkBotApplicationService({
      channelService: { configure } as unknown as LarkChannelService,
      registrar: { register: vi.fn(async () => ({ client_id: "cli_existing" })) },
      verifyPermissions: vi.fn().mockRejectedValue(new Error("verification unavailable")),
      logger: pino({ enabled: false }),
    });
    const failed = await waitForTerminalState(
      service,
      service.start({ appId: "cli_existing", botId: "bot-existing" }).id,
    );
    expect(failed.status).toBe("failed");
    expect(configure).not.toHaveBeenCalled();
  });

  test("rejects a different returned app identity before verification", async () => {
    const configure = vi.fn();
    const verifyPermissions = vi.fn();
    const service = new LarkBotApplicationService({
      channelService: { configure } as unknown as LarkChannelService,
      registrar: { register: vi.fn(async () => ({ client_id: "cli_different" })) },
      verifyPermissions,
      logger: pino({ enabled: false }),
    });
    const failed = await waitForTerminalState(
      service,
      service.start({ appId: "cli_existing", botId: "bot-existing" }).id,
    );
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("App ID");
    expect(verifyPermissions).not.toHaveBeenCalled();
    expect(configure).not.toHaveBeenCalled();
  });

  test("waits for verification before completing or restarting an existing bot", async () => {
    let finish!: (binding: LarkBotPermissionBinding) => void;
    const configure = vi.fn();
    const verifyPermissions = vi.fn(
      () =>
        new Promise<LarkBotPermissionBinding>((resolve) => {
          finish = resolve;
        }),
    );
    const service = new LarkBotApplicationService({
      channelService: {
        configure,
        assertBotApplicationPermissionBinding,
      } as unknown as LarkChannelService,
      registrar: { register: vi.fn(async () => ({ client_id: "cli_existing" })) },
      verifyPermissions,
      logger: pino({ enabled: false }),
    });
    const started = service.start({ appId: "cli_existing", botId: "bot-existing" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.get(started.id)?.status).toBe("registering");
    expect(configure).not.toHaveBeenCalled();
    finish({ botId: "bot-existing", credentialFingerprint: "verified-credentials" });
    expect((await waitForTerminalState(service, started.id)).status).toBe("completed");
    expect(configure).toHaveBeenCalledOnce();
  });

  test("reports a sanitized registration failure", async () => {
    const registrar: LarkAppRegistrar = {
      register: vi.fn(async () => {
        throw new Error("request failed token_abcdefghijklmnopqrstuvwxyz123456");
      }),
    };
    const service = new LarkBotApplicationService({
      channelService: {} as LarkChannelService,
      registrar,
      logger: pino({ enabled: false }),
    });

    const started = service.start();
    const failed = await waitForTerminalState(service, started.id);

    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("***");
    expect(failed.error).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });
});
