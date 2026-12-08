import { z } from "zod";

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
  clientToken: string;
  grants: ModelGrant[];
  maxBodyBytes: number;
  maxConcurrency: number;
  defaultDeadlineMs: number;
  /** native command-runner provider id，默认 "mir"。 */
  provider: string;
}

export const ModelGrantSchema = z.object({
  alias: z.string().min(1),
  model: z.string().min(1),
});

export const ModelApiConfigSchema = z.object({
  clientToken: z.string().min(1),
  grants: z.array(ModelGrantSchema),
  maxBodyBytes: z.number().int().positive(),
  maxConcurrency: z.number().int().positive(),
  defaultDeadlineMs: z.number().int().positive(),
  provider: z.string().min(1).default("mir"),
});

/** 解析已授权别名 → 真实模型；未授权别名返回 null。 */
export function resolveGrantedModel(config: ModelApiConfig, requestedAlias: string): string | null {
  const grant = config.grants.find((candidate) => candidate.alias === requestedAlias);
  return grant ? grant.model : null;
}

/** 请求体字节数是否在 maxBodyBytes 上限内。 */
export function isBodyWithinLimit(config: ModelApiConfig, byteLength: number): boolean {
  return byteLength <= config.maxBodyBytes;
}
