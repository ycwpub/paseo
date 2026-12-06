import { createHash } from "node:crypto";
import type { AlertTroubleshooterConfig } from "@getpaseo/protocol/messages";
import type {
  LarkChannelStore,
  StoredLarkChannelConfig,
} from "../channels/lark/lark-channel-store.js";
import type { BambooBotCredentialStore } from "./bamboo-bot-credential-store.js";

export interface ResolvedBambooBotCredential {
  identity: string;
  config: StoredLarkChannelConfig;
}

export const BAMBOO_UNRELATED_CREDENTIAL_ENV_KEYS = [
  "LARKSUITE_CLI_APP_ID",
  "LARKSUITE_CLI_APP_SECRET",
  "LARKSUITE_CLI_BRAND",
  "LARKSUITE_CLI_USER_ACCESS_TOKEN",
  "LARKSUITE_CLI_TENANT_ACCESS_TOKEN",
] as const;

function customChannelConfig(appId: string, appSecret: string): StoredLarkChannelConfig {
  return {
    enabled: true,
    appId,
    appSecret,
    encryptKey: null,
    verificationToken: null,
    domain: "feishu",
    target: {
      kind: "workspace",
      provider: null,
      model: null,
      cwd: null,
      workspaceId: null,
    },
    substitute: {
      enabled: false,
      openId: null,
      name: null,
    },
  };
}

function bytedcliProfile(identity: string, appId: string): string {
  const digest = createHash("sha256").update(`${identity}\0${appId}`).digest("hex").slice(0, 16);
  return `paseo-bamboo-${digest}`;
}

export class BambooBotCredentialResolver {
  constructor(
    private readonly channelStore: Pick<LarkChannelStore, "getBot">,
    private readonly customStore: BambooBotCredentialStore,
  ) {}

  async resolve(config: AlertTroubleshooterConfig): Promise<ResolvedBambooBotCredential> {
    if (config.bot.kind === "existing") {
      const bot = this.channelStore.getBot(config.bot.botId);
      if (!bot) throw new Error(`飞书机器人 ${config.bot.botId} 不存在`);
      return { identity: `existing:${config.bot.botId}`, config: bot.config };
    }
    const credential = await this.customStore.get(config.bot.credentialId);
    if (!credential || credential.appId !== config.bot.appId) {
      throw new Error("Bamboo 专用飞书机器人凭证不存在或 App ID 已变更，请重新填写 App Secret");
    }
    return {
      identity: `custom:${config.bot.credentialId}:${credential.appId}`,
      config: customChannelConfig(credential.appId, credential.appSecret),
    };
  }

  async commandEnvironment(
    config: AlertTroubleshooterConfig,
    base: NodeJS.ProcessEnv = process.env,
  ): Promise<NodeJS.ProcessEnv> {
    const resolved = await this.resolve(config);
    const credential = resolved.config;
    const profile = bytedcliProfile(resolved.identity, credential.appId ?? "");
    const env = { ...base };
    delete env.BYTEDCLI_PROFILE;
    delete env.PASEO_BAMBOO_BYTEDCLI_PROFILE;
    for (const key of BAMBOO_UNRELATED_CREDENTIAL_ENV_KEYS) delete env[key];
    env.LARKSUITE_CLI_STRICT_MODE = "off";
    env.FEISHU_BOT_APP_ID = credential.appId ?? "";
    env.FEISHU_BOT_APP_SECRET = credential.appSecret ?? "";
    env.FEISHU_APP_ID = credential.appId ?? "";
    env.FEISHU_APP_SECRET = credential.appSecret ?? "";
    env.LARK_CLI_APP_ID = credential.appId ?? "";
    env.LARK_CLI_APP_SECRET = credential.appSecret ?? "";
    env.BYTEDCLI_PROFILE = profile;
    env.PASEO_BAMBOO_BYTEDCLI_PROFILE = profile;
    return env;
  }
}
