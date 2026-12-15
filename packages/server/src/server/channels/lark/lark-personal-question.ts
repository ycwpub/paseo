import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "../../agent/agent-sdk-types.js";

/** A personal-substitute question is answered by plain text in the owner's own chat. */
export interface LarkPersonalQuestion {
  key: string;
  title: string;
  options: string[];
  multiple: boolean;
  secret: boolean;
}

interface PendingPersonalQuestion {
  agentId: string;
  accountId: string;
  chatId: string;
  request: AgentPermissionRequest;
  questions: LarkPersonalQuestion[];
  expiresAt: number;
}

export interface LarkPersonalQuestionPorts {
  sendText(accountId: string, chatId: string, text: string): Promise<unknown>;
  respond(agentId: string, requestId: string, response: AgentPermissionResponse): Promise<void>;
  now?: () => number;
  ttlMs?: number;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 4000) : "";
}

export function normalizeLarkPersonalQuestions(
  request: AgentPermissionRequest,
): LarkPersonalQuestion[] {
  const raw = request.input?.questions;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10)
    throw new Error("Unsupported personal question form");
  const normalized = raw.map((item) => {
    const value = record(item);
    const options = Array.isArray(value.options)
      ? value.options.map((option) => text(record(option).label)).filter(Boolean)
      : [];
    if (options.length > 100) throw new Error("Personal question option limit exceeded");
    return {
      key: text(value.header) || text(value.id) || text(value.question),
      title: text(value.question),
      options,
      multiple: value.multiSelect === true,
      secret: value.isSecret === true,
    };
  });
  if (
    normalized.some((question) => !question.key || !question.title) ||
    new Set(normalized.map((question) => question.key)).size !== normalized.length
  ) {
    throw new Error("Unsupported personal question keys");
  }
  return normalized;
}

export function formatLarkPersonalQuestionText(questions: LarkPersonalQuestion[]): string {
  const lines = ["Paseo 需要你补充信息："];
  const multiple = questions.length > 1;
  questions.forEach((question, index) => {
    lines.push(`${multiple ? `${index + 1}. ` : ""}${question.title}`);
    if (question.options.length) {
      lines.push(...question.options.map((label, optionIndex) => `  ${optionIndex + 1}. ${label}`));
      if (question.multiple) lines.push("  （多选请用逗号分隔序号）");
    }
  });
  lines.push("请回复对应内容；选择项可回复序号或选项文字。");
  return lines.join("\n");
}

function resolveOptionLabel(question: LarkPersonalQuestion, input: string): string | null {
  if (question.options.includes(input)) return input;
  const index = Number(input);
  if (Number.isInteger(index) && index >= 1 && index <= question.options.length)
    return question.options[index - 1]!;
  return null;
}

function resolveAnswer(question: LarkPersonalQuestion, input: string): string | null {
  if (!question.options.length) {
    if (input.length > 4000) return null;
    return input;
  }
  const parts = input
    .split(/[,，、]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    if (!question.multiple) return null;
    const resolved = parts.map((part) => resolveOptionLabel(question, part));
    if (resolved.some((value) => value === null)) return null;
    return resolved.join(", ");
  }
  return resolveOptionLabel(question, input);
}

export function parseLarkPersonalQuestionReply(
  questions: LarkPersonalQuestion[],
  reply: string,
): Record<string, string> | null {
  const trimmed = reply.trim();
  if (!trimmed) return null;
  const values =
    questions.length > 1
      ? trimmed
          .split(/\r?\n/)
          .map((part) => part.trim())
          .filter(Boolean)
      : [trimmed];
  if (values.length !== questions.length) return null;
  const answers: Record<string, string> = {};
  for (const [index, question] of questions.entries()) {
    const value = resolveAnswer(question, values[index]!);
    if (value === null) return null;
    answers[question.key] = value;
  }
  return answers;
}

export class LarkPersonalQuestionService {
  private readonly pending = new Map<string, PendingPersonalQuestion>();
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(private readonly ports: LarkPersonalQuestionPorts) {
    this.now = ports.now ?? Date.now;
    this.ttlMs = Math.min(Math.max(ports.ttlMs ?? 10 * 60_000, 1), 30 * 60_000);
  }

  async publish(
    context: { agentId: string; accountId: string; chatId: string },
    request: AgentPermissionRequest,
  ): Promise<void> {
    if (request.kind !== "question") return;
    this.expire();
    const questions = normalizeLarkPersonalQuestions(request);
    if (questions.some((question) => question.secret)) return;
    const key = `${context.accountId}:${context.chatId}`;
    const existing = this.pending.get(key);
    if (existing && existing.request.id === request.id) return;
    await this.ports.sendText(
      context.accountId,
      context.chatId,
      formatLarkPersonalQuestionText(questions),
    );
    this.pending.set(key, {
      agentId: context.agentId,
      accountId: context.accountId,
      chatId: context.chatId,
      request,
      questions,
      expiresAt: this.now() + this.ttlMs,
    });
  }

  async consumeReply(input: {
    accountId: string;
    chatId: string;
    fromId: string;
    userId: string;
    reply: string;
  }): Promise<boolean> {
    this.expire();
    const key = `${input.accountId}:${input.chatId}`;
    const entry = this.pending.get(key);
    if (!entry || input.fromId !== input.userId) return false;
    const answers = parseLarkPersonalQuestionReply(entry.questions, input.reply);
    if (!answers) {
      await this.ports
        .sendText(input.accountId, input.chatId, "没有识别到有效回答，请按提示重新回复。")
        .catch(() => undefined);
      return false;
    }
    this.pending.delete(key);
    await this.ports.respond(entry.agentId, entry.request.id, {
      behavior: "allow",
      selectedActionId: "allow",
      updatedInput: { ...entry.request.input, answers },
    });
    return true;
  }

  resolve(agentId: string, requestId: string): void {
    for (const [key, entry] of this.pending) {
      if (entry.agentId === agentId && entry.request.id === requestId) this.pending.delete(key);
    }
  }

  private expire(): void {
    for (const [key, entry] of this.pending) {
      if (this.now() >= entry.expiresAt) this.pending.delete(key);
    }
  }
}
