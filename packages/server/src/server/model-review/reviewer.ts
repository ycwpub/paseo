import { z } from "zod";
import type { AgentPromptInput } from "../agent/agent-sdk-types.js";
import type { AgentManager } from "../agent/agent-manager.js";
import {
  generateStructuredAgentResponse,
  getStructuredAgentResponse,
  StructuredAgentTimeoutError,
} from "../agent/agent-response-loop.js";
import type { ProviderOptionsPatch } from "../agent/option-controls.js";
import { modelScenarioProviderOptions } from "@getpaseo/protocol/model-scenarios";
import type { ResolvedModelReviewTarget } from "@getpaseo/protocol/model-review";

export interface ModelReviewLogger {
  warn: (obj: object, msg?: string) => void;
  info?: (obj: object, msg?: string) => void;
}

export const ModelReviewVerdictSchema = z.object({
  passed: z.boolean(),
  summary: z.string().default(""),
  suggestions: z.string().default(""),
  finalAnswer: z.string().default(""),
});
export type ModelReviewVerdict = z.infer<typeof ModelReviewVerdictSchema>;

export interface ModelReviewHistoryEntry {
  round: number;
  passed: boolean;
  summary: string;
  suggestions: string;
}

export interface ModelReviewInput {
  manager: AgentManager;
  agentId: string;
  cwd: string;
  taskPrompt: AgentPromptInput;
  currentResult: string;
  activity: string;
  round: number;
  maxRounds: number;
  history: readonly ModelReviewHistoryEntry[];
  target: ResolvedModelReviewTarget;
  timeoutMs?: number;
  logger?: ModelReviewLogger;
}

export const MODEL_REVIEW_TIMEOUT_MS = 180_000;
const MAX_TASK_PROMPT_CHARS = 4_000;
const MAX_RESULT_CHARS = 12_000;
const MAX_ACTIVITY_CHARS = 8_000;

export const MODEL_REVIEW_SYSTEM_PROMPT = [
  "你是独立的任务结果审核模型，只负责只读审核另一个模型完成的结果是否正确、完整地满足任务要求。",
  "规则：",
  "- 只依据任务请求、工作区信息、执行活动摘要、当前结果和历史审核记录进行判断。",
  "- 禁止修改文件、执行命令、调用工具或向用户提问；你只输出审核结论。",
  "- 若结果正确且完整满足任务要求，passed=true，并在 finalAnswer 中给出可以直接展示给用户的最终答案（必要时整理格式；当前结果已合适时可原样返回）。",
  "- 若结果存在错误、遗漏或关键结论缺少验证，passed=false，在 summary 中说明问题，在 suggestions 中给出具体可执行的修改建议，finalAnswer 留空字符串。",
  "- 优先指出最关键、最影响正确性的问题，不要提出与任务无关的额外要求。",
  "- 只输出符合要求 JSON Schema 的 JSON。",
].join("\n");

function truncate(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const head = trimmed.slice(0, Math.floor(maxChars * 0.4));
  const tail = trimmed.slice(-Math.floor(maxChars * 0.6));
  return `${head}\n…（已省略 ${trimmed.length - maxChars} 字）…\n${tail}`;
}

export function promptInputToText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  return prompt
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "image") return "[图片]";
      return "text" in block && typeof block.text === "string" ? block.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

export function buildModelReviewPrompt(input: {
  taskPrompt: AgentPromptInput;
  cwd?: string;
  currentResult: string;
  activity: string;
  round: number;
  maxRounds: number;
  history: readonly ModelReviewHistoryEntry[];
  customPrompt?: string;
}): string {
  const historyText =
    input.history.length === 0
      ? "无"
      : input.history
          .map(
            (entry) =>
              `第 ${entry.round} 轮：未通过\n问题：${entry.summary || "（未说明）"}\n建议：${entry.suggestions || "（未提供）"}`,
          )
          .join("\n\n");
  const sections = [
    "请审核以下任务结果。",
    "",
    "【任务请求】",
    truncate(promptInputToText(input.taskPrompt), MAX_TASK_PROMPT_CHARS) || "（空）",
    "",
    "【工作区】",
    input.cwd || "（未知）",
    "",
    `【审核轮次】第 ${input.round} / ${input.maxRounds} 轮`,
    "",
    "【当前模型结果】",
    truncate(input.currentResult, MAX_RESULT_CHARS) || "（空）",
    "",
    "【本轮执行活动摘要】",
    truncate(input.activity, MAX_ACTIVITY_CHARS) || "（无）",
    "",
    "【历史审核记录】",
    historyText,
  ];
  const customPrompt = input.customPrompt?.trim();
  if (customPrompt) {
    sections.push("", "【额外审核要求】", truncate(customPrompt, 4_000));
  }
  return sections.join("\n");
}

export function buildModelReworkPrompt(input: {
  round: number;
  maxRounds: number;
  verdict: ModelReviewVerdict;
}): string {
  const summary = input.verdict.summary.trim() || "审核模型认为当前结果未满足任务要求。";
  const suggestions = input.verdict.suggestions.trim();
  return [
    `审核模型在第 ${input.round}/${input.maxRounds} 轮审核中认为当前结果未通过。`,
    `审核意见：${summary}`,
    ...(suggestions ? [`修改建议：${suggestions}`] : []),
    "",
    "请基于当前会话上下文修正上述问题，完成后直接给出修正后的最终答案。",
  ].join("\n");
}

export async function runModelReview(input: ModelReviewInput): Promise<ModelReviewVerdict | null> {
  const prompt = buildModelReviewPrompt({
    taskPrompt: input.taskPrompt,
    cwd: input.cwd,
    currentResult: input.currentResult,
    activity: input.activity,
    round: input.round,
    maxRounds: input.maxRounds,
    history: input.history,
    customPrompt: input.target.prompt,
  });
  try {
    if (input.target.mode === 1) return await runSameSessionModelReview(input, prompt);
    return await generateStructuredAgentResponse({
      manager: input.manager,
      agentConfig: {
        provider: input.target.provider,
        cwd: input.cwd,
        model: input.target.model,
        thinkingOptionId: input.target.thinkingOptionId ?? undefined,
        providerOptions: modelScenarioProviderOptions({
          provider: input.target.provider,
          speed: input.target.speed,
          planMode: input.target.planMode,
        }),
        systemPrompt: MODEL_REVIEW_SYSTEM_PROMPT,
        mcpServers: {},
        internal: true,
        title: "审核模型",
      },
      prompt,
      schema: ModelReviewVerdictSchema,
      schemaName: "ModelReviewVerdict",
      maxRetries: 1,
      timeoutMs: input.timeoutMs ?? MODEL_REVIEW_TIMEOUT_MS,
    });
  } catch (error) {
    input.logger?.warn(
      {
        err: error,
        round: input.round,
        mode: input.target.mode,
        reviewer: `${input.target.provider}/${input.target.model}`,
      },
      "Model review failed; keeping the original result",
    );
    return null;
  }
}

async function restoreSameSessionReview(input: {
  manager: AgentManager;
  agentId: string;
  provider: string;
  model: string | null;
  thinkingOptionId: string | null;
  providerOptions: ProviderOptionsPatch;
  reviewerOptions: Record<string, unknown>;
  modelChanged: boolean;
  thinkingChanged: boolean;
  optionsChanged: boolean;
  logger?: ModelReviewLogger;
}): Promise<void> {
  const attempt = async (label: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      input.logger?.warn(
        { err: error, agentId: input.agentId, step: label },
        "Failed to restore main agent configuration after same-session review",
      );
    }
  };
  if (input.modelChanged) {
    await attempt("model", () =>
      input.manager.setAgentModel(input.agentId, input.model, {
        expectedProvider: input.provider,
      }),
    );
  }
  if (input.thinkingChanged) {
    await attempt("thinkingOption", () =>
      input.manager.setAgentThinkingOption(input.agentId, input.thinkingOptionId, {
        expectedProvider: input.provider,
      }),
    );
  }
  if (!input.optionsChanged) return;
  const restorePatch: ProviderOptionsPatch = {};
  for (const key of Object.keys(input.reviewerOptions)) {
    restorePatch[key] = key in input.providerOptions ? input.providerOptions[key] : null;
  }
  await attempt("providerOptions", () =>
    input.manager.setAgentOptions(input.agentId, restorePatch, {
      expectedProvider: input.provider,
    }),
  );
}

async function runSameSessionModelReview(
  input: ModelReviewInput,
  prompt: string,
): Promise<ModelReviewVerdict> {
  const agent = input.manager.getAgent(input.agentId);
  if (!agent) throw new Error("主 Agent 不存在，无法执行同会话审核");
  if (agent.provider !== input.target.provider) {
    throw new Error(
      `同会话审核要求审核模型与主模型使用同一提供方（主模型 ${agent.provider}，审核模型 ${input.target.provider}）`,
    );
  }
  const originalModel = agent.config.model ?? null;
  const originalThinkingOptionId = agent.config.thinkingOptionId ?? null;
  const originalProviderOptions = Object.assign(
    {},
    agent.config.providerOptions,
  ) as ProviderOptionsPatch;
  const reviewerOptions = modelScenarioProviderOptions({
    provider: input.target.provider,
    speed: input.target.speed,
    planMode: input.target.planMode,
  });
  const timeoutMs = input.timeoutMs ?? MODEL_REVIEW_TIMEOUT_MS;
  const modelChanged = input.target.model !== originalModel;
  const thinkingChanged = (input.target.thinkingOptionId ?? null) !== originalThinkingOptionId;
  const optionsChanged = Object.keys(reviewerOptions).length > 0;
  try {
    if (modelChanged) {
      await input.manager.setAgentModel(input.agentId, input.target.model, {
        expectedProvider: input.target.provider,
      });
    }
    if (thinkingChanged) {
      await input.manager.setAgentThinkingOption(
        input.agentId,
        input.target.thinkingOptionId ?? null,
        { expectedProvider: input.target.provider },
      );
    }
    if (optionsChanged) {
      await input.manager.setAgentOptions(input.agentId, reviewerOptions, {
        expectedProvider: input.target.provider,
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        getStructuredAgentResponse({
          caller: async (nextPrompt) => {
            const result = await input.manager.runAgent(
              input.agentId,
              `${MODEL_REVIEW_SYSTEM_PROMPT}\n\n${nextPrompt}`,
            );
            if (typeof result.finalText === "string" && result.finalText.length > 0) {
              return result.finalText;
            }
            return (
              result.timeline.findLast((item) => item.type === "assistant_message")?.text ?? ""
            );
          },
          prompt,
          schema: ModelReviewVerdictSchema,
          schemaName: "ModelReviewVerdict",
          maxRetries: 1,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            if (typeof input.manager.cancelAgentRun === "function") {
              void input.manager.cancelAgentRun(input.agentId).catch(() => undefined);
            }
            reject(new StructuredAgentTimeoutError(timeoutMs));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await restoreSameSessionReview({
      manager: input.manager,
      agentId: input.agentId,
      provider: input.target.provider,
      model: originalModel,
      thinkingOptionId: originalThinkingOptionId,
      providerOptions: originalProviderOptions,
      reviewerOptions,
      modelChanged,
      thinkingChanged,
      optionsChanged,
      logger: input.logger,
    });
  }
}
