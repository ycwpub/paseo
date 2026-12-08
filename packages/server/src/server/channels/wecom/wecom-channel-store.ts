import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type pino from "pino";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";

const WECOM_CHANNEL_STORE_VERSION = 1;

const StoredWecomChannelConfigSchema = z.object({
  botId: z.string().nullable(),
  secret: z.string().nullable(),
  enabled: z.boolean(),
});

type StoredWecomChannelConfig = z.infer<typeof StoredWecomChannelConfigSchema>;

const WecomChannelStorePayloadSchema = z.object({
  version: z.literal(WECOM_CHANNEL_STORE_VERSION),
  config: StoredWecomChannelConfigSchema,
});

type WecomChannelStorePayload = z.infer<typeof WecomChannelStorePayloadSchema>;

/** 通过 RPC 回传的公开配置，绝不包含 secret 明文。 */
export interface WecomChannelPublicConfig {
  botId: string;
  enabled: boolean;
  hasSecret: boolean;
}

export interface ConfigureWecomChannelInput {
  botId?: string;
  secret?: string;
  enabled?: boolean;
}

function createDefaultPayload(): WecomChannelStorePayload {
  return {
    version: WECOM_CHANNEL_STORE_VERSION,
    config: {
      botId: null,
      secret: null,
      enabled: false,
    },
  };
}

function trimToNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toPublicConfig(config: StoredWecomChannelConfig): WecomChannelPublicConfig {
  return {
    botId: config.botId ?? "",
    enabled: config.enabled,
    hasSecret: Boolean(config.secret),
  };
}

export class WecomChannelStore {
  private readonly filePath: string;
  private readonly logger: pino.Logger;
  private loaded = false;
  private payload: WecomChannelStorePayload = createDefaultPayload();

  constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.filePath = path.join(options.paseoHome, "channels", "wecom.json");
    this.logger = options.logger.child({ module: "wecom-channel-store" });
  }

  getFilePath(): string {
    return this.filePath;
  }

  /** 返回公开配置；未配置任何 botId/secret 时返回 null。 */
  getConfig(): WecomChannelPublicConfig | null {
    this.ensureLoaded();
    const { config } = this.payload;
    if (!config.botId && !config.secret) {
      return null;
    }
    return toPublicConfig(config);
  }

  /** 部分更新配置；空字符串字段会被忽略（保留原值）。 */
  configure(input: ConfigureWecomChannelInput): WecomChannelPublicConfig {
    this.ensureLoaded();
    const config: StoredWecomChannelConfig = {
      botId: trimToNull(input.botId) ?? this.payload.config.botId,
      secret: trimToNull(input.secret) ?? this.payload.config.secret,
      enabled: input.enabled ?? this.payload.config.enabled,
    };
    this.replaceAndPersist({ version: WECOM_CHANNEL_STORE_VERSION, config });
    return toPublicConfig(config);
  }

  /**
   * 仅供后续真实长连接拨号（连 wss://openws.work.weixin.qq.com）使用，
   * 绝不通过任何 RPC 响应回传明文。
   */
  getSecret(): string | null {
    this.ensureLoaded();
    return this.payload.config.secret;
  }

  private ensureLoaded(): void {
    if (this.loaded) {
      return;
    }
    if (!existsSync(this.filePath)) {
      this.payload = createDefaultPayload();
      this.loaded = true;
      return;
    }
    ensurePrivateFile(this.filePath);
    const raw = readFileSync(this.filePath, "utf8");
    try {
      this.payload = WecomChannelStorePayloadSchema.parse(JSON.parse(raw));
    } catch (error) {
      this.logger.error(
        { err: error, filePath: this.filePath },
        "Failed to parse WeCom channel store",
      );
      throw error;
    }
    this.loaded = true;
  }

  private replaceAndPersist(payload: WecomChannelStorePayload): void {
    const parsed = WecomChannelStorePayloadSchema.parse(payload);
    writePrivateFileAtomicSync(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
