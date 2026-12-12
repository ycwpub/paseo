import { randomUUID } from "node:crypto";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "../../agent/agent-sdk-types.js";
import type { LarkThreadReplyResult } from "./lark-client-adapter.js";
import type { LarkCardAction, LarkCardActionResult } from "./lark-transport-types.js";

export interface LarkInteractionBinding {
  botId: string;
  appId: string;
  chatId: string;
  userOpenId: string;
  agentId: string;
  replyMessageId?: string;
  sourceMessageId?: string;
}
export interface LarkInteractionPorts {
  getPending(agentId: string): AgentPermissionRequest[];
  respond(agentId: string, requestId: string, response: AgentPermissionResponse): Promise<void>;
  send(
    binding: LarkInteractionBinding,
    card: unknown,
    nonce: string,
  ): Promise<LarkThreadReplyResult>;
  now?: () => number;
  ttlMs?: number;
  isAuthorized?(binding: LarkInteractionBinding): boolean;
}
interface Question {
  key: string;
  title: string;
  options: string[];
  multiple: boolean;
}
interface PendingInteraction {
  binding: LarkInteractionBinding;
  request: AgentPermissionRequest;
  nonce: string;
  expiresAt: number;
  messageId: string | null;
  consumed: boolean;
  publishing?: Promise<void>;
  questions: Question[];
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 4000) : "";
}
function questions(request: AgentPermissionRequest): Question[] {
  if (request.kind !== "question") return [];
  const raw = request.input?.questions;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10)
    throw new Error("Unsupported Lark question form");
  const normalized = raw.map((item) => {
    const value = record(item);
    if (value.isSecret === true) throw new Error("Secret questions must be answered in Paseo");
    const options = Array.isArray(value.options)
      ? value.options.map((option) => text(record(option).label)).filter(Boolean)
      : [];
    if (options.length > 100) throw new Error("Lark question option limit exceeded");
    return {
      key: text(value.header) || text(value.id) || text(value.question),
      title: text(value.question),
      options,
      multiple: value.multiSelect === true,
    };
  });
  if (
    normalized.some((q) => !q.key || !q.title) ||
    new Set(normalized.map((q) => q.key)).size !== normalized.length
  ) {
    throw new Error("Unsupported Lark question keys");
  }
  return normalized;
}
function actions(request: AgentPermissionRequest) {
  return request.actions?.length
    ? request.actions
    : [
        {
          id: "allow",
          label: request.kind === "question" ? "Submit" : "Allow once",
          behavior: "allow" as const,
        },
        { id: "deny", label: "Deny", behavior: "deny" as const },
      ];
}
function card(entry: PendingInteraction): unknown {
  const button = (action: ReturnType<typeof actions>[number], submit = false) => ({
    tag: "button",
    text: { tag: "plain_text", content: action.label },
    type: action.behavior === "allow" ? "primary" : "danger",
    ...(submit ? { name: "submit", action_type: "form_submit" } : {}),
    behaviors: [
      {
        type: "callback",
        value: {
          kind: "paseo_permission",
          nonce: entry.nonce,
          requestId: entry.request.id,
          actionId: action.id,
        },
      },
    ],
  });
  const choices = actions(entry.request);
  const elements: unknown[] = [
    {
      tag: "markdown",
      content:
        text(entry.request.description) || text(entry.request.title) || text(entry.request.name),
    },
  ];
  if (entry.questions.length) {
    const fields = entry.questions.flatMap((q, index) => [
      { tag: "markdown", content: q.title },
      q.options.length
        ? {
            tag: q.multiple ? "multi_select_static" : "select_static",
            name: `q${index}`,
            required: true,
            placeholder: { tag: "plain_text", content: "Choose an answer" },
            options: q.options.map((label) => ({
              text: { tag: "plain_text", content: label },
              value: label,
            })),
          }
        : {
            tag: "input",
            name: `q${index}`,
            required: true,
            max_length: 4000,
            placeholder: { tag: "plain_text", content: "Your answer" },
          },
    ]);
    const allow = choices.find((action) => action.behavior === "allow");
    if (!allow) throw new Error("Question request has no submit action");
    elements.push({
      tag: "form",
      name: "question_form",
      elements: [...fields, button(allow, true)],
    });
  }
  const outside = entry.questions.length
    ? choices.filter((action) => action.behavior === "deny")
    : choices;
  if (outside.length)
    elements.push({
      tag: "column_set",
      columns: outside.map((action) => ({
        tag: "column",
        width: "weighted",
        weight: 1,
        elements: [button(action)],
      })),
    });
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      title: { tag: "plain_text", content: text(entry.request.title) || "Agent response required" },
    },
    body: { elements },
  };
}
function identity(binding: LarkInteractionBinding, requestId: string): string {
  return JSON.stringify([
    binding.botId,
    binding.appId,
    binding.chatId,
    binding.userOpenId,
    binding.agentId,
    requestId,
  ]);
}
function result(
  type: LarkCardActionResult["toast"]["type"],
  content: string,
): LarkCardActionResult {
  return { toast: { type, content } };
}
function matchesBinding(botId: string, action: LarkCardAction, entry: PendingInteraction): boolean {
  const binding = entry.binding;
  return (
    botId === binding.botId &&
    action.appId === binding.appId &&
    action.chatId === binding.chatId &&
    action.userOpenId === binding.userOpenId &&
    action.value.requestId === entry.request.id
  );
}
async function waitForPublication(publishing: Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      publishing.then(
        () => true,
        () => false,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function formAnswers(
  entry: PendingInteraction,
  formValue: Record<string, unknown>,
): Record<string, string> | null {
  const answers: Record<string, string> = {};
  for (const [index, question] of entry.questions.entries()) {
    const value = formValue[`q${index}`];
    const values = Array.isArray(value) ? value : [value];
    if (
      values.length === 0 ||
      (!question.multiple && values.length !== 1) ||
      values.length > 100 ||
      values.some(
        (answer) =>
          typeof answer !== "string" ||
          !answer.trim() ||
          answer.length > 4000 ||
          (question.options.length > 0 && !question.options.includes(answer)),
      )
    )
      return null;
    answers[question.key] = question.multiple ? values.join(", ") : (values[0] as string);
  }
  return answers;
}

export class LarkInteractionService {
  private readonly entries = new Map<string, PendingInteraction>();
  private readonly nonces = new Map<string, PendingInteraction>();
  private readonly consumedRequests = new Map<string, { agentId: string; requestId: string }>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  constructor(private readonly ports: LarkInteractionPorts) {
    this.now = ports.now ?? Date.now;
    this.ttlMs = Math.min(Math.max(ports.ttlMs ?? 10 * 60_000, 1), 30 * 60_000);
  }

  async publish(binding: LarkInteractionBinding, request: AgentPermissionRequest): Promise<void> {
    for (const [key, consumed] of this.consumedRequests) {
      if (
        !this.ports
          .getPending(consumed.agentId)
          .some((pending) => pending.id === consumed.requestId)
      )
        this.consumedRequests.delete(key);
    }
    for (const [key, entry] of this.entries) {
      if (this.now() >= entry.expiresAt) {
        this.entries.delete(key);
        this.nonces.delete(entry.nonce);
      }
    }
    if (!this.ports.getPending(binding.agentId).some((pending) => pending.id === request.id))
      return;
    if (this.consumedRequests.has(JSON.stringify([binding.agentId, request.id]))) return;
    const key = identity(binding, request.id);
    let entry = this.entries.get(key);
    if (entry?.publishing) return entry.publishing;
    if (entry?.messageId || entry?.consumed) return;
    if (!entry) {
      if (this.entries.size >= 512) throw new Error("Lark pending interaction limit exceeded");
      entry = {
        binding: { ...binding },
        request,
        nonce: randomUUID(),
        expiresAt: this.now() + this.ttlMs,
        messageId: null,
        consumed: false,
        questions: questions(request),
      };
      this.entries.set(key, entry);
      this.nonces.set(entry.nonce, entry);
    }
    const current = entry;
    current.publishing = (async () => {
      const receipt = await this.ports.send(current.binding, card(current), current.nonce);
      current.messageId = receipt.messageId;
    })();
    try {
      await current.publishing;
    } finally {
      current.publishing = undefined;
    }
  }

  reactionTarget(
    botId: string,
    appId: string,
    messageId: string,
  ): import("./agent-dock/reactions.js").ReactionTarget | null {
    const entry = [...this.entries.values()].find(
      (candidate) =>
        candidate.binding.botId === botId &&
        candidate.binding.appId === appId &&
        candidate.messageId === messageId &&
        this.now() < candidate.expiresAt,
    );
    if (!entry) return null;
    const pending =
      !entry.consumed &&
      this.ports
        .getPending(entry.binding.agentId)
        .some((request) => request.id === entry.request.id);
    const recommended =
      entry.questions.length === 1 &&
      !entry.questions[0]!.multiple &&
      entry.questions[0]!.options.filter((option) => /\(recommended\)|（推荐）/i.test(option))
        .length === 1;
    return {
      id: `permission:${entry.request.id}`,
      botId,
      appId,
      chatId: entry.binding.chatId,
      messageId,
      agentId: entry.binding.agentId,
      operatorOpenId: entry.binding.userOpenId,
      pending,
      kind: entry.request.kind === "question" ? "question" : "permission",
      unambiguousRecommendation: recommended,
    };
  }

  async confirmReaction(
    target: import("./agent-dock/reactions.js").ReactionTarget,
    intent: "confirm" | "reject",
    operator: import("./agent-dock/reactions.js").LarkReaction,
  ): Promise<void> {
    const entry = [...this.entries.values()].find(
      (candidate) =>
        candidate.binding.botId === target.botId &&
        candidate.binding.appId === target.appId &&
        candidate.messageId === target.messageId &&
        candidate.binding.agentId === target.agentId,
    );
    if (!entry || entry.binding.userOpenId !== operator.operatorId)
      throw new Error("Native reaction request unavailable");
    const selected = actions(entry.request).find(
      (action) => action.behavior === (intent === "confirm" ? "allow" : "deny"),
    );
    if (!selected) throw new Error("Native reaction response unavailable");
    const recommendation = entry.questions[0]?.options.find((option) =>
      /\(recommended\)|（推荐）/i.test(option),
    );
    const response = await this.handleAction(target.botId, {
      appId: operator.appId,
      chatId: operator.chatId,
      messageId: operator.messageId,
      userOpenId: operator.operatorId,
      value: {
        kind: "paseo_permission",
        nonce: entry.nonce,
        actionId: selected.id,
        requestId: entry.request.id,
      },
      formValue: recommendation ? { q0: recommendation } : {},
    });
    if (response.toast.type !== "success")
      throw new Error("Native reaction response did not succeed");
  }

  async handleAction(botId: string, action: LarkCardAction): Promise<LarkCardActionResult> {
    const entry =
      typeof action.value.nonce === "string" ? this.nonces.get(action.value.nonce) : undefined;
    if (!entry || action.value.kind !== "paseo_permission" || this.now() >= entry.expiresAt) {
      return result("error", "This request has expired or is unavailable");
    }
    const b = entry.binding;
    if (!matchesBinding(botId, action, entry))
      return result("error", "This request does not belong to this conversation");
    if (entry.publishing && !(await waitForPublication(entry.publishing)))
      return result("error", "This card is still being delivered; try again");
    if (this.isUnavailable(entry, action)) return result("error", "This request is unavailable");
    const selected = actions(entry.request).find((choice) => choice.id === action.value.actionId);
    if (!selected) return result("error", "Invalid response action");
    if (this.ports.isAuthorized && !this.ports.isAuthorized(b))
      return result("error", "This conversation is no longer authorized");
    const requestKey = JSON.stringify([b.agentId, entry.request.id]);
    if (entry.consumed || this.consumedRequests.has(requestKey)) {
      return result("info", "This request has already been handled");
    }
    if (!this.ports.getPending(b.agentId).some((pending) => pending.id === entry.request.id)) {
      return result("error", "This request is no longer pending");
    }
    let response: AgentPermissionResponse = {
      behavior: selected.behavior,
      selectedActionId: selected.id,
    };
    if (selected.behavior === "allow" && entry.questions.length) {
      const answers = formAnswers(entry, action.formValue);
      if (!answers) return result("error", "Please provide a valid answer to every question");
      response = {
        ...response,
        behavior: "allow",
        updatedInput: { ...entry.request.input, answers },
      };
    }
    // Consume before awaiting the provider: failures can have an unknown remote outcome.
    if (this.consumedRequests.size >= 512)
      return result("error", "Too many unresolved responses; check the request in Paseo");
    this.consumedRequests.set(requestKey, { agentId: b.agentId, requestId: entry.request.id });
    entry.consumed = true;
    try {
      await this.ports.respond(b.agentId, entry.request.id, response);
      return result("success", "Response sent");
    } catch {
      return result("error", "Response delivery failed; check the request in Paseo");
    }
  }

  private isUnavailable(entry: PendingInteraction, action: LarkCardAction): boolean {
    return (
      this.now() >= entry.expiresAt ||
      this.nonces.get(entry.nonce) !== entry ||
      action.messageId !== entry.messageId
    );
  }

  resolve(agentId: string, requestId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.binding.agentId === agentId && entry.request.id === requestId)
        entry.consumed = true;
    }
  }

  closeBot(botId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.binding.botId === botId) {
        this.entries.delete(key);
        this.nonces.delete(entry.nonce);
      }
    }
  }

  closeMessage(botId: string, appId: string, chatId: string, messageId: string): void {
    for (const entry of this.entries.values()) {
      const binding = entry.binding;
      if (
        binding.botId === botId &&
        binding.appId === appId &&
        binding.chatId === chatId &&
        [entry.messageId, binding.replyMessageId, binding.sourceMessageId].includes(messageId)
      ) {
        entry.consumed = true;
      }
    }
  }
}
