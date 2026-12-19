import { z } from "zod";
import {
  MODEL_API_DEFAULT_DEADLINE_MS,
  MODEL_API_DEFAULT_MAX_BODY_BYTES,
  MODEL_API_DEFAULT_MAX_CONCURRENCY,
  MODEL_API_DEFAULT_PROVIDER,
  MODEL_API_MAX_BODY_BYTES_LIMIT,
  MODEL_API_MAX_CONCURRENCY_LIMIT,
  MODEL_API_MAX_DEADLINE_MS_LIMIT,
} from "@getpaseo/protocol/model-api/model-api-messages";

/**
 * B17 loopback 模型 API —— 配置。
 *
 * 仅 loopback：mandatory client token、模型别名授权（grants）、请求体/并发/deadline 上限。
 * 不复用「未设 daemon password 就免鉴权」行为；client token 缺失或错误一律拒绝。
 */

export interface ModelGrant {
  /** 客户端可用的模型别名。 */
  alias: string;
  /** 别名解析到的真实模型名。 */
  model: string;
}

export interface ModelApiConfig {
  enabled: boolean;
  clientToken: string;
  grants: ModelGrant[];
  maxBodyBytes: number;
  maxConcurrency: number;
  defaultDeadlineMs: number;
  /** native command-runner provider id。 */
  provider: string;
}

export const ModelGrantSchema = z.object({
  alias: z.string().trim().min(1),
  model: z.string().trim().min(1),
});

export const ModelApiConfigSchema = z.object({
  enabled: z.boolean().default(true),
  clientToken: z.string().min(1),
  grants: z.array(ModelGrantSchema).min(1),
  maxBodyBytes: z.number().int().positive().max(MODEL_API_MAX_BODY_BYTES_LIMIT),
  maxConcurrency: z.number().int().positive().max(MODEL_API_MAX_CONCURRENCY_LIMIT),
  defaultDeadlineMs: z.number().int().positive().max(MODEL_API_MAX_DEADLINE_MS_LIMIT),
  provider: z.string().min(1).default(MODEL_API_DEFAULT_PROVIDER),
});

export const DEFAULT_MODEL_API_LIMITS = {
  maxBodyBytes: MODEL_API_DEFAULT_MAX_BODY_BYTES,
  maxConcurrency: MODEL_API_DEFAULT_MAX_CONCURRENCY,
  defaultDeadlineMs: MODEL_API_DEFAULT_DEADLINE_MS,
} as const;

/** 解析已授权别名 → 真实模型；未授权别名返回 null。 */
export function resolveGrantedModel(config: ModelApiConfig, requestedAlias: string): string | null {
  const grant = config.grants.find((candidate) => candidate.alias === requestedAlias);
  return grant ? grant.model : null;
}

/** 请求体字节数是否在 maxBodyBytes 上限内。 */
export function isBodyWithinLimit(config: ModelApiConfig, byteLength: number): boolean {
  return byteLength <= config.maxBodyBytes;
}
