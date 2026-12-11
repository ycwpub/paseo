import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type pino from "pino";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";
import { wecomToken } from "./wecom-async.js";

const WECOM_CHANNEL_STORE_VERSION = 1;

export const WecomUserIdSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value !== "*" && wecomToken(value, 200));
const ExecutionFieldsSchema = z.object({
  name: z.string().max(64).optional(),
  projectId: z.string().max(200).optional(),
  provider: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  modeId: z.string().max(200).optional(),
  thinkingOptionId: z.string().max(200).optional(),
  cwd: z.string().max(4096).optional(),
  ownerUserId: WecomUserIdSchema.optional(),
  allowedUsers: z.array(WecomUserIdSchema).max(100).optional(),
  verifiedAt: z.number().finite().nonnegative().optional(),
});

const StoredWecomChannelConfigSchema = z
  .object({
    botId: z.string().nullable(),
    secret: z.string().nullable(),
    enabled: z.boolean(),
  })
  .extend(ExecutionFieldsSchema.shape);

type StoredWecomChannelConfig = z.infer<typeof StoredWecomChannelConfigSchema>;

const WecomChannelStorePayloadSchema = z.object({
  version: z.literal(WECOM_CHANNEL_STORE_VERSION),
  config: StoredWecomChannelConfigSchema,
});

type WecomChannelStorePayload = z.infer<typeof WecomChannelStorePayloadSchema>;

/** 通过 RPC 回传的公开配置，绝不包含 secret 明文。 */
export interface WecomChannelPublicConfig extends z.infer<typeof ExecutionFieldsSchema> {
  botId: string;
  enabled: boolean;
  hasSecret: boolean;
}

export interface ConfigureWecomChannelInput extends z.infer<typeof ExecutionFieldsSchema> {
  botId?: string;
  secret?: string;
  enabled?: boolean;
}

export function normalizeWecomConfigurationUpdate(
  input: ConfigureWecomChannelInput,
  current: WecomChannelPublicConfig | null,
): ConfigureWecomChannelInput {
  return input.projectId !== undefined &&
    input.projectId !== current?.projectId &&
    input.cwd === undefined
    ? { ...input, cwd: undefined }
    : input;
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
  const { secret: _secret, botId, ...fields } = config;
  return {
    ...fields,
    botId: botId ?? "",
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
    const botId = trimToNull(input.botId) ?? this.payload.config.botId;
    const changed = Boolean(this.payload.config.botId && botId !== this.payload.config.botId);
    if (changed && !trimToNull(input.secret)) throw new Error("wecom_new_secret_required");
    const fields = ExecutionFieldsSchema.parse(
      normalizeWecomConfigurationUpdate(input, this.getConfig()),
    );
    const config: StoredWecomChannelConfig = {
      ...this.payload.config,
      ...fields,
      botId,
      secret: trimToNull(input.secret) ?? this.payload.config.secret,
      enabled: input.enabled ?? this.payload.config.enabled,
    };
    if (changed) {
      delete config.ownerUserId;
      delete config.verifiedAt;
      config.allowedUsers = [];
    }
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

  clear(): void {
    this.replaceAndPersist(createDefaultPayload());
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
    } catch {
      this.logger.error("Failed to parse WeCom channel store");
      throw new Error("wecom_configuration_invalid");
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
