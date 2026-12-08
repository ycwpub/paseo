import { z } from "zod";

/**
 * B18 零额外注入 —— 执行配置解析。
 *
 * 持久化的可选执行 profile 解析为 ResolvedExecutionProfile。零注入模式跳过所有可选
 * 注入/组合（assistant 初始 prompt、Project/cloud context、plugin instructions、自动
 * MCP、native Paseo tools、skill 同步、prompt composer），但不删除 native CLI 用户配置。
 * mandatory standards 来自 buildProjectKnowledgePrompt，属于强制规范，零模式下依然保留；
 * 若存在与零注入不相容的强制规范，或检测到 owned global skill/plugin 残留（不可满足
 * 状态），则返回 reject，create/resume/reload 一律拒绝。tool auditing / network
 * isolation / delegated egress 等权限机制继续由宿主执行，不受本开关影响。
 */

export const OPTIONAL_INJECTIONS = [
  "assistantInitialPrompt",
  "projectContext",
  "cloudContext",
  "pluginInstructions",
  "autoMcp",
  "nativeTools",
  "skillMaterialization",
  "promptComposition",
] as const;

export type OptionalInjection = (typeof OPTIONAL_INJECTIONS)[number];

export interface ExecutionProfileConfig {
  zeroInjection: boolean;
}

export interface ExecutionProfileInput {
  config: ExecutionProfileConfig;
  /** 强制规范（来自 buildProjectKnowledgePrompt），零模式下也必须保留。 */
  mandatoryStandards: string[];
  /** 是否存在与零注入不相容的强制规范。 */
  mandatoryZeroInjectionConflict: boolean;
  /** 是否检测到 owned global skill/plugin 残留（不可满足状态）。 */
  globalResidual: boolean;
}

export interface ResolvedExecutionProfile {
  zeroInjection: boolean;
  skip: Record<OptionalInjection, boolean>;
  mandatoryStandards: string[];
  reject: string | null;
}

export const ExecutionProfileConfigSchema = z.object({
  zeroInjection: z.boolean(),
});

export function resolveExecutionProfile(input: ExecutionProfileInput): ResolvedExecutionProfile {
  const config = ExecutionProfileConfigSchema.parse(input.config);
  const skip = Object.fromEntries(
    OPTIONAL_INJECTIONS.map((key) => [key, config.zeroInjection]),
  ) as Record<OptionalInjection, boolean>;

  let reject: string | null = null;
  if (config.zeroInjection) {
    if (input.globalResidual) {
      reject = "owned global skill/plugin residual detected; zero injection unsatisfiable";
    } else if (input.mandatoryZeroInjectionConflict) {
      reject = "mandatory standard conflicts with zero injection";
    }
  }

  return {
    zeroInjection: config.zeroInjection,
    skip,
    mandatoryStandards: [...input.mandatoryStandards],
    reject,
  };
}
