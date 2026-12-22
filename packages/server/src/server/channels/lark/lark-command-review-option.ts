import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import {
  DEFAULT_MODEL_REVIEW_MODE,
  type ModelReviewConfig,
  type ModelReviewMode,
} from "@getpaseo/protocol/model-review";

export type LarkCommandReviewOption =
  | { kind: "mode"; mode: ModelReviewMode }
  | { kind: "enable" }
  | { kind: "disable" };

export interface LarkCommandReviewParseResult {
  request: string;
  option?: LarkCommandReviewOption;
  error?: string;
}

const REVIEW_FLAGS = new Set(["-review", "--review"]);

function parseReviewValue(value: string): LarkCommandReviewOption | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "0" || normalized === "1" || normalized === "2") {
    return { kind: "mode", mode: Number(normalized) as ModelReviewMode };
  }
  if (["off", "none", "false", "disable", "关闭", "关"].includes(normalized)) {
    return { kind: "disable" };
  }
  if (["on", "true", "enable", "开启", "开"].includes(normalized)) {
    return { kind: "enable" };
  }
  return null;
}

function hasReviewerModelConfig(config: ModelReviewConfig | null | undefined): boolean {
  return Boolean(config?.modelScenarioId || (config?.provider && config?.model));
}

/**
 * Parse `-review` (mode 0: same model, separate session), `-review <0|1|2|on|off>` and
 * `--review=<value>` from a command request. A bare `-review` leaves the following text as
 * the request unless it is a recognized review value (or an invalid numeric mode).
 */
export function parseLarkCommandReviewOption(text: string): LarkCommandReviewParseResult {
  const tokens = text.split(/\s+/u);
  const kept: string[] = [];
  let option: LarkCommandReviewOption | undefined;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (!token) continue;
    if (REVIEW_FLAGS.has(token.toLowerCase())) {
      const next = tokens[index + 1];
      const parsedNext = next ? parseReviewValue(next) : null;
      if (parsedNext) {
        option = parsedNext;
        index += 1;
        continue;
      }
      if (next && /^\d+$/u.test(next.trim())) {
        return {
          request: text.trim(),
          error: `无效的审核参数：${next}（可用 0/1/2 开启审核，或 off 关闭审核）`,
        };
      }
      option = { kind: "mode", mode: 0 };
      continue;
    }
    const match = /^(?:-review|--review)=(.*)$/iu.exec(token);
    if (!match) {
      kept.push(token);
      continue;
    }
    const value = match[1]!;
    const parsed = parseReviewValue(value);
    if (!parsed) {
      return {
        request: text.trim(),
        error: `无效的审核参数：${value}（可用 0/1/2 开启审核，或 off 关闭审核）`,
      };
    }
    option = parsed;
  }
  return { request: kept.join(" ").trim(), option };
}

export function applyLarkCommandReviewOption<T extends LarkCommandConfig>(
  config: T,
  option: LarkCommandReviewOption,
): T {
  const current: ModelReviewConfig = config.target.review ?? {};
  let next: ModelReviewConfig;
  if (option.kind === "disable") next = { ...current, enabled: false };
  else if (option.kind === "enable")
    next = { ...current, enabled: true, mode: current.mode ?? DEFAULT_MODEL_REVIEW_MODE };
  else next = { ...current, enabled: true, mode: option.mode };
  return { ...config, target: { ...config.target, review: next } };
}

export function reviewOptionValidationError(
  config: LarkCommandConfig,
  option: LarkCommandReviewOption,
): string | null {
  if (option.kind === "disable") return null;
  const current = config.target.review;
  const mode = option.kind === "mode" ? option.mode : (current?.mode ?? DEFAULT_MODEL_REVIEW_MODE);
  if (mode === 0) return null;
  if (!hasReviewerModelConfig(current)) {
    return "开启审核模式 1/2 需要先为任务配置审核模型（模型场景或提供方和模型）";
  }
  return null;
}
