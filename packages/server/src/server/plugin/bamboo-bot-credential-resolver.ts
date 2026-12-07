import { createHash } from "node:crypto";
import type { AlertTroubleshooterConfig, AlertTaskAuthBinding } from "@getpaseo/protocol/messages";
import type {
  LarkChannelStore,
  StoredLarkChannelConfig,
} from "../channels/lark/lark-channel-store.js";
import type { BambooBotCredentialStore } from "./bamboo-bot-credential-store.js";

export interface ResolvedBambooBotCredential {
  identity: string;
  config: StoredLarkChannelConfig;
}

export interface AlertTaskAuthProof {
  binding: AlertTaskAuthBinding;
  isCurrent: () => boolean;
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

function larkCliProfile(env: NodeJS.ProcessEnv): string | null {
  const profiles = [env.LARKSUITE_CLI_PROFILE, env.LARK_CLI_PROFILE].filter(
    (value): value is string => value !== undefined,
  );
  const profile = profiles[0];
  return profile &&
    /^[a-zA-Z0-9_.:@-]{1,256}$/u.test(profile) &&
    profiles.every((value) => value === profile)
    ? profile
    : null;
}

export class BambooBotCredentialResolver {
  constructor(
    private readonly channelStore: Pick<LarkChannelStore, "getBot">,
    private readonly customStore: Pick<BambooBotCredentialStore, "get"> &
      Partial<Pick<BambooBotCredentialStore, "getWithValidity">>,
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
      config: {
        ...customChannelConfig(credential.appId, credential.appSecret),
        ...(credential.revision ? { credentialRevision: credential.revision } : {}),
      },
    };
  }

  async taskAuthBinding(
    config: AlertTroubleshooterConfig,
    base: NodeJS.ProcessEnv = process.env,
  ): Promise<AlertTaskAuthBinding> {
    const resolved = await this.resolve(config);
    return this.bindingFromCredential(config, resolved, base);
  }

  async taskAuthProof(
    config: AlertTroubleshooterConfig,
    base: NodeJS.ProcessEnv = process.env,
  ): Promise<AlertTaskAuthProof> {
    if (config.bot.kind === "existing") {
      const botId = config.bot.botId;
      const resolved = await this.resolve(config);
      const appId = resolved.config.appId;
      const revision = resolved.config.credentialRevision;
      return {
        binding: this.bindingFromCredential(config, resolved, base),
        isCurrent: () => {
          const current = this.channelStore.getBot(botId);
          return (
            current !== null &&
            current.config.appId === appId &&
            current.config.credentialRevision === revision
          );
        },
      };
    }
    const proof = await this.customStore.getWithValidity?.(config.bot.credentialId);
    if (!proof || proof.credential.appId !== config.bot.appId) {
      throw new Error("Bamboo credential proof is unavailable");
    }
    const { credential } = proof;
    return {
      binding: this.bindingFromCredential(
        config,
        {
          identity: `custom:${credential.credentialId}:${credential.appId}`,
          config: {
            ...customChannelConfig(credential.appId, credential.appSecret),
            ...(credential.revision ? { credentialRevision: credential.revision } : {}),
          },
        },
        base,
      ),
      isCurrent: proof.isCurrent,
    };
  }

  private bindingFromCredential(
    config: AlertTroubleshooterConfig,
    resolved: ResolvedBambooBotCredential,
    base: NodeJS.ProcessEnv,
  ): AlertTaskAuthBinding {
    return {
      source: "current_config",
      appId: resolved.config.appId,
      botId: config.bot.kind === "existing" ? config.bot.botId : null,
      botSource: config.bot.kind,
      credentialId: config.bot.kind === "custom" ? config.bot.credentialId : null,
      channel: "bot",
      bytedcliProfile: bytedcliProfile(resolved.identity, resolved.config.appId ?? ""),
      larkCliProfile: larkCliProfile(base),
      credentialRevision: resolved.config.credentialRevision ?? null,
      actorOpenId: null,
      expiresAt: null,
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
