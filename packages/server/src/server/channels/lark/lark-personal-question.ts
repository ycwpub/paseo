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

/** Where the question was asked, so answers and hints land in the same chat and topic. */
export interface LarkPersonalQuestionTopic {
  chatId: string;
  threadId?: string | null;
  rootId?: string | null;
  messageId?: string | null;
}

export interface LarkPersonalQuestionRecord {
  agentId: string;
  accountId: string;
  topic: LarkPersonalQuestionTopic;
  request: AgentPermissionRequest;
  questions: LarkPersonalQuestion[];
  expiresAt: number;
}

export interface LarkPersonalQuestionPorts {
  sendText(accountId: string, topic: LarkPersonalQuestionTopic, text: string): Promise<unknown>;
  respond(agentId: string, requestId: string, response: AgentPermissionResponse): Promise<void>;
  /** Durable pending questions; a daemon restart must not turn a reply into a new instruction. */
  load?(): Promise<unknown>;
  save?(records: LarkPersonalQuestionRecord[]): Promise<void>;
  now?: () => number;
  ttlMs?: number;
}

const CANCEL_REPLIES = new Set(["取消", "cancel", "skip", "跳过"]);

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
      ? value.options
          .map((option) => (typeof option === "string" ? text(option) : text(record(option).label)))
          .filter(Boolean)
      : [];
    if (options.length > 100) throw new Error("Personal question option limit exceeded");
    return {
      key: text(value.header) || text(value.id) || text(value.question) || text(value.title),
      title: text(value.question) || text(value.title),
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
  lines.push(
    multiple
      ? `共 ${questions.length} 个问题，请按顺序分 ${questions.length} 行回复。`
      : "请回复对应内容；选择项可回复序号或选项文字。",
  );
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

/** A reply may carry the command that routed it, e.g. `/ai 1`; the answer is what follows. */
function stripCommandPrefix(reply: string): string {
  return reply.replace(/^\/[^\s]+\s+/u, "").trim();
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

function replyHint(questions: LarkPersonalQuestion[]): string {
  const lines =
    questions.length > 1
      ? [
          `没有识别到有效回答，共 ${questions.length} 个问题，请按顺序分 ${questions.length} 行回复。`,
        ]
      : ["没有识别到有效回答，请按提示重新回复。"];
  lines.push("回复「取消」可跳过该问题。");
  return lines.join("\n");
}

function restore(value: unknown): LarkPersonalQuestionRecord | null {
  const raw = record(value);
  const request = record(raw.request);
  const topic = record(raw.topic);
  const questions = Array.isArray(raw.questions) ? raw.questions : [];
  const expiresAt = typeof raw.expiresAt === "number" ? raw.expiresAt : 0;
  if (
    typeof raw.agentId !== "string" ||
    typeof raw.accountId !== "string" ||
    typeof topic.chatId !== "string" ||
    typeof request.id !== "string" ||
    !request.input ||
    questions.length === 0 ||
    !expiresAt
  )
    return null;
  const normalized = questions
    .map((item) => {
      const question = record(item);
      const options = Array.isArray(question.options)
        ? question.options.filter((option): option is string => typeof option === "string")
        : [];
      return {
        key: text(question.key),
        title: text(question.title),
        options,
        multiple: question.multiple === true,
        secret: question.secret === true,
      };
    })
    .filter((question) => question.key && question.title);
  if (normalized.length !== questions.length) return null;
  return {
    agentId: raw.agentId,
    accountId: raw.accountId,
    topic: {
      chatId: topic.chatId,
      threadId: typeof topic.threadId === "string" ? topic.threadId : null,
      rootId: typeof topic.rootId === "string" ? topic.rootId : null,
      messageId: typeof topic.messageId === "string" ? topic.messageId : null,
    },
    request: {
      ...(raw.request as AgentPermissionRequest),
      input: request.input as AgentPermissionRequest["input"],
    },
    questions: normalized,
    expiresAt,
  };
}

export class LarkPersonalQuestionService {
  private readonly pending = new Map<string, LarkPersonalQuestionRecord>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private loading: Promise<void> | null = null;
  private loaded = false;

  constructor(private readonly ports: LarkPersonalQuestionPorts) {
    this.now = ports.now ?? Date.now;
    this.ttlMs = Math.min(Math.max(ports.ttlMs ?? 10 * 60_000, 1), 30 * 60_000);
  }

  async publish(
    context: { agentId: string; accountId: string; topic: LarkPersonalQuestionTopic },
    request: AgentPermissionRequest,
  ): Promise<void> {
    if (request.kind !== "question") return;
    await this.ensureLoaded();
    this.expire();
    const questions = normalizeLarkPersonalQuestions(request);
    if (questions.some((question) => question.secret)) return;
    const key = this.key(context.accountId, context.topic.chatId);
    const existing = this.pending.get(key);
    if (existing && existing.request.id === request.id) return;
    await this.ports.sendText(
      context.accountId,
      context.topic,
      formatLarkPersonalQuestionText(questions),
    );
    this.pending.set(key, {
      agentId: context.agentId,
      accountId: context.accountId,
      topic: context.topic,
      request,
      questions,
      expiresAt: this.now() + this.ttlMs,
    });
    await this.persist();
  }

  async consumeReply(input: {
    accountId: string;
    chatId: string;
    fromId: string;
    userId: string;
    reply: string;
  }): Promise<boolean> {
    await this.ensureLoaded();
    this.expire();
    const key = this.key(input.accountId, input.chatId);
    const entry = this.pending.get(key);
    if (!entry || input.fromId !== input.userId) return false;
    const reply = stripCommandPrefix(input.reply);
    if (CANCEL_REPLIES.has(reply)) {
      this.pending.delete(key);
      await this.persist();
      await this.ports
        .sendText(input.accountId, entry.topic, "已跳过该问题。")
        .catch(() => undefined);
      await this.ports
        .respond(entry.agentId, entry.request.id, {
          behavior: "deny",
          message: "用户通过飞书跳过该问题",
        })
        .catch(() => undefined);
      return true;
    }
    const answers = parseLarkPersonalQuestionReply(entry.questions, reply);
    if (!answers) {
      // Keep the question pending and consume the message: falling through would dispatch the
      // reply as a new instruction and interrupt the turn that asked the question.
      await this.ports
        .sendText(input.accountId, entry.topic, replyHint(entry.questions))
        .catch(() => undefined);
      return true;
    }
    this.pending.delete(key);
    await this.persist();
    await this.ports.respond(entry.agentId, entry.request.id, {
      behavior: "allow",
      selectedActionId: "allow",
      updatedInput: { ...entry.request.input, answers },
    });
    return true;
  }

  resolve(agentId: string, requestId: string): void {
    let changed = false;
    for (const [key, entry] of this.pending) {
      if (entry.agentId === agentId && entry.request.id === requestId) {
        this.pending.delete(key);
        changed = true;
      }
    }
    if (changed) void this.persist().catch(() => undefined);
  }

  private key(accountId: string, chatId: string): string {
    return `${accountId}:${chatId}`;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded || !this.ports.load) return;
    this.loading ??= (async () => {
      const saved = await this.ports.load!().catch(() => null);
      if (Array.isArray(saved)) {
        for (const item of saved) {
          const restored = restore(item);
          if (!restored) continue;
          this.pending.set(this.key(restored.accountId, restored.topic.chatId), restored);
        }
      }
      this.expire();
    })().finally(() => {
      this.loaded = true;
      this.loading = null;
    });
    await this.loading;
  }

  private async persist(): Promise<void> {
    if (!this.ports.save) return;
    await this.ports.save(Array.from(this.pending.values()));
  }

  private expire(): void {
    let changed = false;
    for (const [key, entry] of this.pending) {
      if (this.now() >= entry.expiresAt) {
        this.pending.delete(key);
        changed = true;
      }
    }
    if (changed) void this.persist().catch(() => undefined);
  }
}
