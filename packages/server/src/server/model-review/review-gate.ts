import type { ModelReviewConfig, ModelReviewMainModel } from "@getpaseo/protocol/model-review";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import type {
  AgentManager,
  AgentPromptSubmissionOptions,
  ManagedAgent,
} from "../agent/agent-manager.js";
import type {
  AgentPromptInput,
  AgentRunResult,
  AgentTimelineItem,
} from "../agent/agent-sdk-types.js";
import { curateAgentActivity } from "../agent/activity-curator.js";
import { resolveEffectiveReviewConfig } from "./config.js";
import {
  buildModelReworkPrompt,
  runModelReview,
  type ModelReviewHistoryEntry,
  type ModelReviewInput,
  type ModelReviewLogger,
  type ModelReviewVerdict,
} from "./reviewer.js";

export interface ModelReviewGateOptions {
  manager: AgentManager;
  scenarios: () => readonly ModelScenario[];
  logger?: ModelReviewLogger;
  runReview?: (input: ModelReviewInput) => Promise<ModelReviewVerdict | null>;
  timeoutMs?: number;
  beginSameSessionReview?: (agentId: string) => void;
  endSameSessionReview?: (agentId: string) => void;
}

export interface ModelReviewRunParams {
  agentId: string;
  prompt: AgentPromptInput;
  result: AgentRunResult;
  review?: ModelReviewConfig | null;
  options?: AgentPromptSubmissionOptions;
  clearPending?: () => void;
}

export interface ModelReviewStreamParams {
  agentId: string;
  prompt: AgentPromptInput;
  timeline: readonly AgentTimelineItem[];
  finalText?: string;
  review?: ModelReviewConfig | null;
  options?: AgentPromptSubmissionOptions;
  clearPending?: () => void;
}

interface ReviewLoopInput {
  agentId: string;
  prompt: AgentPromptInput;
  review?: ModelReviewConfig | null;
  options?: AgentPromptSubmissionOptions;
  timeline: readonly AgentTimelineItem[];
  finalText: string;
  clearPending?: () => void;
}

const SKIPPED_LABELS = ["lark.modelProbe", "lark.substitute.classification"];

function continuationOptions(options?: AgentPromptSubmissionOptions) {
  if (!options) return undefined;
  const {
    clientMessageId: _clientMessageId,
    uploadedImages: _uploadedImages,
    resumeFrom: _resumeFrom,
    originalSession: _originalSession,
    ...rest
  } = options;
  return rest;
}

function mainModelOf(agent: ManagedAgent): ModelReviewMainModel | null {
  const model = agent.config?.model ?? agent.runtimeInfo?.model ?? null;
  if (!model) return null;
  const options = Object.assign(
    {},
    agent.config?.providerOptions,
    agent.effectiveOptions,
  ) as Record<string, unknown>;
  let speed: string | null = null;
  if (agent.provider === "codex") {
    if (typeof options.service_tier === "string") speed = options.service_tier;
  } else if (typeof options.fast_mode === "boolean") {
    speed = options.fast_mode ? "priority" : "default";
  }
  const planMode = typeof options.plan_mode === "boolean" ? options.plan_mode : null;
  return {
    provider: agent.provider,
    model,
    thinkingOptionId: agent.config?.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    speed,
    planMode,
  };
}

function lastAssistantText(timeline: readonly AgentTimelineItem[]): string {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index];
    if (item?.type === "assistant_message" && item.text.trim()) return item.text.trim();
  }
  return "";
}

export class ModelReviewGate {
  private readonly runReview: (input: ModelReviewInput) => Promise<ModelReviewVerdict | null>;

  constructor(private readonly options: ModelReviewGateOptions) {
    this.runReview = options.runReview ?? runModelReview;
  }

  private shouldSkip(agentId: string): boolean {
    const agent = this.options.manager.getAgent(agentId);
    if (!agent) return true;
    if (agent.internal || agent.config?.internal) return true;
    const labels = agent.labels ?? {};
    return SKIPPED_LABELS.some((label) => Boolean(labels[label]));
  }

  async applyToRun(params: ModelReviewRunParams): Promise<AgentRunResult> {
    const outcome = await this.reviewLoop({
      agentId: params.agentId,
      prompt: params.prompt,
      review: params.review,
      options: params.options,
      timeline: params.result.timeline,
      finalText: params.result.finalText,
      clearPending: params.clearPending,
    });
    if (!outcome) return params.result;
    return {
      ...params.result,
      finalText: outcome.finalText,
      timeline: [...outcome.timeline],
    };
  }

  async applyToStream(params: ModelReviewStreamParams): Promise<void> {
    const timeline = [...params.timeline];
    const finalText = params.finalText ?? lastAssistantText(timeline);
    await this.reviewLoop({
      agentId: params.agentId,
      prompt: params.prompt,
      review: params.review,
      options: params.options,
      timeline,
      finalText,
      clearPending: params.clearPending,
    });
  }

  private async reviewLoop(
    input: ReviewLoopInput,
  ): Promise<{ finalText: string; timeline: AgentTimelineItem[] } | null> {
    if (this.shouldSkip(input.agentId)) return null;
    const agent = this.options.manager.getAgent(input.agentId);
    if (!agent) return null;
    const effectiveReview = agent.config?.review ?? input.review;
    const target = resolveEffectiveReviewConfig(
      effectiveReview,
      this.options.scenarios(),
      mainModelOf(agent),
    );
    if (!target) return null;

    const timeline = [...input.timeline];
    let finalText = input.finalText;
    const history: ModelReviewHistoryEntry[] = [];

    for (let round = 1; round <= target.maxRounds; round += 1) {
      const currentText = finalText.trim() || lastAssistantText(timeline);
      const activity = curateAgentActivity(timeline);
      let verdict: ModelReviewVerdict | null;
      try {
        verdict = await this.runReviewWithMode(
          {
            manager: this.options.manager,
            agentId: input.agentId,
            cwd: agent.cwd,
            taskPrompt: input.prompt,
            currentResult: currentText,
            activity,
            round,
            maxRounds: target.maxRounds,
            history: [...history],
            target,
            timeoutMs: this.options.timeoutMs,
            logger: this.options.logger,
          },
          target.mode === 1,
        );
      } catch (error) {
        this.options.logger?.warn(
          { err: error, agentId: input.agentId, round },
          "Model review threw; keeping the original result",
        );
        return { finalText, timeline };
      }
      if (!verdict) return { finalText, timeline };

      if (verdict.passed) {
        finalText = await this.applyPassedVerdict({
          agentId: input.agentId,
          currentText,
          finalText,
          verdict,
          timeline,
        });
        return { finalText, timeline };
      }

      history.push({
        round,
        passed: false,
        summary: verdict.summary,
        suggestions: verdict.suggestions,
      });
      if (round >= target.maxRounds) {
        this.options.logger?.warn(
          {
            agentId: input.agentId,
            maxRounds: target.maxRounds,
            summary: verdict.summary,
          },
          "Model review reached the maximum rounds without passing; returning the latest result",
        );
        return { finalText, timeline };
      }

      const reworkPrompt = buildModelReworkPrompt({ round, maxRounds: target.maxRounds, verdict });
      input.options?.startupSignal?.throwIfAborted();
      input.clearPending?.();
      const nextResult = await this.options.manager.runAgent(
        input.agentId,
        reworkPrompt,
        continuationOptions(input.options),
      );
      finalText = nextResult.finalText;
      timeline.length = 0;
      timeline.push(...nextResult.timeline);
      if (nextResult.canceled) return { finalText, timeline };
    }
    return { finalText, timeline };
  }

  private async runReviewWithMode(
    input: ModelReviewInput,
    sameSession: boolean,
  ): Promise<ModelReviewVerdict | null> {
    if (!sameSession) return this.runReview(input);
    this.options.beginSameSessionReview?.(input.agentId);
    try {
      return await this.runReview(input);
    } finally {
      this.options.endSameSessionReview?.(input.agentId);
    }
  }

  private async applyPassedVerdict(input: {
    agentId: string;
    currentText: string;
    finalText: string;
    verdict: ModelReviewVerdict;
    timeline: AgentTimelineItem[];
  }): Promise<string> {
    const reviewedAnswer = input.verdict.finalAnswer.trim();
    if (reviewedAnswer && reviewedAnswer !== input.currentText.trim()) {
      const item: AgentTimelineItem = { type: "assistant_message", text: reviewedAnswer };
      try {
        await this.options.manager.appendTimelineItem(input.agentId, item);
      } catch (error) {
        this.options.logger?.warn(
          { err: error, agentId: input.agentId },
          "Failed to append reviewed final answer to the agent timeline",
        );
      }
      input.timeline.push(item);
    }
    return reviewedAnswer || input.currentText || input.finalText;
  }
}
