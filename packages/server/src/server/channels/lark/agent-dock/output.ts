import { z } from "zod";
import {
  LarkTurnSyncPolicySchema,
  type LarkTurnSyncPolicy,
} from "@getpaseo/protocol/channel/lark/agent-dock-types";
import { capabilityKey, LarkCapabilityLedger } from "./ledger.js";
import { larkTextCard } from "../lark-transport-types.js";

export function classifyTurnSource(origin: string): {
  category: keyof LarkTurnSyncPolicy["sources"];
  label: string;
} {
  if (["maintenance", "handoff", "system"].includes(origin))
    return { category: "maintenance", label: origin };
  if (
    ["supervision", "injected", "task-recovery", "board-mention"].includes(origin) ||
    /^assistant-(reply|answer)/.test(origin)
  )
    return { category: "supervision", label: origin };
  if (origin === "schedule") return { category: "schedule", label: "schedule" };
  if (origin === "emoji") return { category: "web", label: "Lark reaction" };
  return { category: "web", label: origin.trim() || "web" };
}

export function withLarkSourceBadge(
  card: Record<string, unknown>,
  origin: string,
  operatorOpenId?: string,
): Record<string, unknown> {
  const body = z.object({ elements: z.array(z.record(z.string(), z.unknown())) }).parse(card.body);
  const source = classifyTurnSource(origin);
  const label = source.label
    .slice(0, 128)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("'", "&#39;")
    .replaceAll('"', "&quot;");
  const elements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      element_id: "source_badge",
      margin: "0px",
      content: `<text_tag color='blue'>${label}</text_tag>`,
    },
  ];
  if (operatorOpenId && /^ou_[A-Za-z0-9_-]+$/.test(operatorOpenId))
    elements.push({
      tag: "markdown",
      element_id: "requester_mention",
      content: `<at id=${operatorOpenId}></at>`,
    });
  return { ...card, body: { ...body, elements: [...elements, ...body.elements] } };
}
export interface SyncTurn {
  turnId: string;
  origin: string;
  state: "queued" | "running" | "completed" | "failed" | "interrupted";
  text: string;
  trace?: readonly string[];
  syncOverride?: boolean;
  alreadyDeliveredInScope?: boolean;
}
export function shouldSyncTurn(
  policy: LarkTurnSyncPolicy,
  turn: Pick<SyncTurn, "origin" | "text" | "syncOverride" | "alreadyDeliveredInScope">,
): boolean {
  if (turn.alreadyDeliveredInScope || ["lark", "feishu", "wecom"].includes(turn.origin))
    return false;
  if (turn.syncOverride !== undefined) return turn.syncOverride;
  if (!policy.enabled || !policy.sources[classifyTurnSource(turn.origin).category]) return false;
  return !(
    turn.origin === "schedule" &&
    policy.filterSilentSchedule &&
    /^(?:NO_REPLY|NO_OUTPUT|HEARTBEAT_OK|\s*)$/i.test(turn.text.trim())
  );
}
export interface LarkOutputBinding {
  botId: string;
  appId: string;
  chatId: string;
  agentId: string;
  replyMessageId?: string;
  operatorOpenId?: string;
}
const BindingSchema = z.object({
  botId: z.string().min(1),
  appId: z.string().min(1),
  chatId: z.string().min(1),
  agentId: z.string().min(1),
  replyMessageId: z.string().optional(),
  operatorOpenId: z.string().optional(),
});
export interface LarkCardOutputHost {
  authorize(binding: LarkOutputBinding): Promise<boolean>;
  /** Use existing LarkDeliveryService, preserving replyMessageId; no fallback to group main stream. */
  send(
    binding: LarkOutputBinding,
    card: Record<string, unknown>,
    deliveryId: string,
  ): Promise<{ messageId: string }>;
  patch(
    binding: LarkOutputBinding,
    messageId: string,
    card: Record<string, unknown>,
  ): Promise<void>;
}
export interface TracePolicy {
  limit: number;
  maxBytes: number;
  hideOnComplete?: boolean;
  progressMessagesEnabled?: boolean;
}
function shouldPublishSyncTurn(turn: SyncTurn, policy: TracePolicy): boolean {
  return (
    ["completed", "failed", "interrupted"].includes(turn.state) ||
    policy.progressMessagesEnabled === true
  );
}
export function boundTrace(
  trace: readonly string[],
  policy: TracePolicy,
  terminal: boolean,
): string[] {
  z.object({
    limit: z.number().int().min(0).max(200),
    maxBytes: z.number().int().min(0).max(28000),
  }).parse(policy);
  if (!policy.limit || !policy.maxBytes || (terminal && policy.hideOnComplete)) return [];
  let remaining = policy.maxBytes;
  const result: string[] = [];
  for (const item of trace.slice(-policy.limit).toReversed()) {
    const chars: string[] = [];
    for (const char of item) {
      const bytes = Buffer.byteLength(char);
      if (bytes > remaining) break;
      remaining -= bytes;
      chars.push(char);
    }
    if (chars.length) result.unshift(chars.join(""));
    if (remaining <= 1) break;
    remaining--;
  }
  return result;
}
export interface LarkTurnSyncHost extends LarkCardOutputHost {
  live(binding: LarkOutputBinding, turnId: string): Promise<boolean>;
  /** Resolve a prepared durable delivery after a crash between send and metadata update. */
  delivered?(binding: LarkOutputBinding, deliveryId: string): Promise<{ messageId: string } | null>;
}
const SyncRecordSchema = z.object({
  binding: BindingSchema,
  turnId: z.string(),
  origin: z.string(),
  status: z.enum(["queued", "running", "completed", "failed", "interrupted"]),
  messageId: z.string().optional(),
  text: z.string(),
});
export class LarkTurnSync {
  private readonly pending = new Map<string, Promise<void>>();
  constructor(
    private readonly ledger: LarkCapabilityLedger,
    private readonly host: LarkTurnSyncHost,
  ) {}
  update(
    binding: LarkOutputBinding,
    turn: SyncTurn,
    policy = LarkTurnSyncPolicySchema.parse({}),
    tracePolicy: TracePolicy = { limit: 20, maxBytes: 12000, hideOnComplete: true },
  ): Promise<void> {
    BindingSchema.parse(binding);
    if (!turn.turnId || !shouldSyncTurn(policy, turn)) return Promise.resolve();
    const key = capabilityKey([
      binding.botId,
      binding.appId,
      binding.chatId,
      binding.agentId,
      binding.replyMessageId,
      turn.turnId,
    ]);
    const task = (this.pending.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.updateInternal(binding, turn, key, tracePolicy));
    this.pending.set(key, task);
    void task
      .finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key);
      })
      .catch(() => {});
    return task;
  }
  private async updateInternal(
    binding: LarkOutputBinding,
    turn: SyncTurn,
    key: string,
    tracePolicy: TracePolicy,
  ) {
    if (!(await this.host.authorize(binding)))
      throw new Error("Lark turn sync binding unauthorized");
    if (!shouldPublishSyncTurn(turn, tracePolicy)) return;
    const previous = this.ledger.get("sync-card", key);
    if (previous?.state === "complete") return;
    const record = previous ? SyncRecordSchema.parse(previous.data) : null;
    const terminal = ["completed", "failed", "interrupted"].includes(turn.state);
    const trace =
      tracePolicy.progressMessagesEnabled === true
        ? boundTrace(turn.trace ?? [], tracePolicy, terminal)
        : [];
    const text = `[${classifyTurnSource(turn.origin).label}] ${turn.state}\n${turn.text}${trace.length ? `\n\n${trace.join("\n")}` : ""}`;
    if (Buffer.byteLength(text) > 28000)
      throw new Error(
        "Lark output too large; split final text through durable delivery before syncing",
      );
    const card = withLarkSourceBadge(
      larkTextCard(text, !terminal),
      turn.origin,
      terminal ? binding.operatorOpenId : undefined,
    );
    const deliveryId = `turn-sync:${key}`;
    let messageId = record?.messageId;
    if (record && !messageId)
      messageId = (await this.host.delivered?.(binding, deliveryId))?.messageId;
    if (!previous)
      await this.ledger.claim("sync-card", key, {
        binding,
        turnId: turn.turnId,
        origin: turn.origin,
        status: turn.state,
        text,
      });
    if (messageId) await this.host.patch(binding, messageId, card);
    else messageId = (await this.host.send(binding, card, deliveryId)).messageId;
    if (!messageId) throw new Error("Lark turn sync delivery has no message ID");
    await this.ledger.set("sync-card", key, terminal ? "complete" : "pending", {
      binding,
      turnId: turn.turnId,
      origin: turn.origin,
      status: turn.state,
      text,
      messageId,
    });
  }
  async recover(): Promise<{
    interrupted: number;
    detached: number;
    reconciliationRequired: number;
  }> {
    const result = { interrupted: 0, detached: 0, reconciliationRequired: 0 };
    for (const record of this.ledger.list("sync-card")) {
      if (record.state === "complete") continue;
      const data = SyncRecordSchema.parse(record.data);
      if (await this.host.live(data.binding, data.turnId)) continue;
      if (!(await this.host.authorize(data.binding))) {
        result.detached++;
        await this.ledger.set("sync-card", record.key, "complete", {
          ...data,
          status: "interrupted",
          detached: true,
        });
        continue;
      }
      const messageId =
        data.messageId ??
        (await this.host.delivered?.(data.binding, `turn-sync:${record.key}`))?.messageId;
      if (!messageId) {
        result.reconciliationRequired++;
        continue;
      }
      const text = `[${classifyTurnSource(data.origin).label}] interrupted by daemon restart\nThis turn was not replayed.`;
      await this.host.patch(
        data.binding,
        messageId,
        withLarkSourceBadge(larkTextCard(text, false), data.origin),
      );
      await this.ledger.set("sync-card", record.key, "complete", {
        ...data,
        messageId,
        text,
        status: "interrupted",
      });
      result.interrupted++;
    }
    return result;
  }
}

const ActionSchema = z.object({
  id: z.string().min(1).max(128),
  label: z.string().min(1).max(100),
  danger: z.boolean().optional(),
});
const FieldSchema = z.object({
  id: z.string().min(1).max(128),
  label: z.string().min(1).max(100),
  required: z.boolean().optional(),
  choices: z.array(ActionSchema).max(50).optional(),
});
export const LarkOutputSpecSchema = z.object({
  pluginId: z.string().min(1).max(256),
  instanceId: z.string().min(1).max(256),
  kind: z.enum(["action", "form", "info"]),
  title: z.string().min(1).max(200),
  text: z.string().max(16000),
  actions: z.array(ActionSchema).max(20).default([]),
  fields: z.array(FieldSchema).max(20).default([]),
  operatorOpenId: z.string().optional(),
});
export type LarkOutputSpec = z.input<typeof LarkOutputSpecSchema>;
type ParsedOutputSpec = z.output<typeof LarkOutputSpecSchema>;
export function renderOutputCard(
  spec: ParsedOutputSpec,
  resolved = false,
): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [{ tag: "markdown", content: spec.text }];
  if (resolved)
    elements.push({ tag: "markdown", content: "Response recorded. This card is locked." });
  else if (spec.kind === "action")
    elements.push({
      tag: "column_set",
      columns: spec.actions.map((action) => ({
        tag: "column",
        width: "weighted",
        weight: 1,
        elements: [
          {
            tag: "button",
            text: { tag: "plain_text", content: action.label },
            type: action.danger ? "danger" : "default",
            behaviors: [
              { type: "callback", value: { action: "agent_dock_output", actionId: action.id } },
            ],
          },
        ],
      })),
    });
  else if (spec.kind === "form")
    elements.push({
      tag: "form",
      name: "response",
      elements: [
        ...spec.fields.map((field) =>
          field.choices
            ? {
                tag: "select_static",
                name: field.id,
                required: field.required ?? false,
                placeholder: { tag: "plain_text", content: field.label },
                options: field.choices.map((choice) => ({
                  text: { tag: "plain_text", content: choice.label },
                  value: choice.id,
                })),
              }
            : {
                tag: "input",
                name: field.id,
                required: field.required ?? false,
                max_length: 4000,
                placeholder: { tag: "plain_text", content: field.label },
              },
        ),
        {
          tag: "button",
          text: { tag: "plain_text", content: "Submit" },
          type: "primary",
          action_type: "form_submit",
          name: "submit",
          behaviors: [{ type: "callback", value: { action: "agent_dock_output" } }],
        },
      ],
    });
  return {
    schema: "2.0",
    header: {
      title: { tag: "plain_text", content: spec.title },
      template: resolved ? "green" : "blue",
    },
    body: { elements },
  };
}
const OutputRecordSchema = z.object({
  binding: BindingSchema,
  turnId: z.string(),
  spec: LarkOutputSpecSchema,
  messageId: z.string().optional(),
});
export interface LarkOutputHost extends LarkCardOutputHost {
  /** Submit through the shared native output-plugin authority; never turn a permission into free text. */
  submit(
    binding: LarkOutputBinding,
    spec: ParsedOutputSpec,
    response: { actionId?: string; fields?: Record<string, string> },
    operatorOpenId: string,
  ): Promise<void>;
}
export class LarkOutputCards {
  constructor(
    private readonly ledger: LarkCapabilityLedger,
    private readonly host: LarkOutputHost,
  ) {}
  bindingForMessage(
    botId: string,
    appId: string,
    chatId: string,
    messageId: string,
  ): LarkOutputBinding | null {
    for (const record of this.ledger.list("output-card")) {
      const data = OutputRecordSchema.parse(record.data);
      if (
        data.messageId === messageId &&
        data.binding.botId === botId &&
        data.binding.appId === appId &&
        data.binding.chatId === chatId
      )
        return data.binding;
    }
    return null;
  }
  async dispatch(binding: LarkOutputBinding, turnId: string, input: LarkOutputSpec): Promise<void> {
    BindingSchema.parse(binding);
    const spec = LarkOutputSpecSchema.parse(input);
    if (spec.kind !== "info" && !spec.operatorOpenId)
      throw new Error("Interactive output card requires an explicit operator lock");
    if (!(await this.host.authorize(binding))) throw new Error("Lark output binding unauthorized");
    const key = capabilityKey([
      binding.botId,
      binding.appId,
      binding.chatId,
      binding.replyMessageId,
      binding.agentId,
      spec.pluginId,
      spec.instanceId,
    ]);
    if (!(await this.ledger.claim("output-card", key, { binding, turnId, spec }))) return;
    const { messageId } = await this.host.send(
      binding,
      withLarkSourceBadge(renderOutputCard(spec), "output-plugin"),
      `output-card:${key}`,
    );
    if (!messageId) throw new Error("Lark output delivery has no message ID");
    await this.ledger.set("output-card", key, "pending", { binding, turnId, spec, messageId });
  }
  async respond(
    actor: LarkOutputBinding & { messageId: string; operatorOpenId: string },
    response: { actionId?: string; fields?: Record<string, string> },
  ): Promise<boolean> {
    const record = this.ledger.list("output-card").find((candidate) => {
      const data = OutputRecordSchema.parse(candidate.data);
      return (
        data.messageId === actor.messageId &&
        data.binding.botId === actor.botId &&
        data.binding.appId === actor.appId &&
        data.binding.chatId === actor.chatId &&
        data.binding.agentId === actor.agentId &&
        data.binding.replyMessageId === actor.replyMessageId
      );
    });
    if (!record || record.state !== "pending") return false;
    const { binding, spec } = OutputRecordSchema.parse(record.data);
    if (
      spec.operatorOpenId !== actor.operatorOpenId ||
      !(await this.host.authorize({ ...binding, operatorOpenId: actor.operatorOpenId }))
    )
      return false;
    if (spec.kind === "info") return false;
    if (
      spec.kind === "action" &&
      (!spec.actions.some((action) => action.id === response.actionId) ||
        response.fields !== undefined)
    )
      return false;
    if (spec.kind === "form") {
      if (
        response.actionId !== undefined ||
        !response.fields ||
        Object.keys(response.fields).some((key) => !spec.fields.some((field) => field.id === key))
      )
        return false;
      if (
        spec.fields.some((field) => {
          const value = response.fields?.[field.id];
          return (
            (field.required && !value?.trim()) ||
            (value !== undefined &&
              (value.length > 4000 ||
                (field.choices && !field.choices.some((choice) => choice.id === value))))
          );
        })
      )
        return false;
    }
    const claimKey = capabilityKey(["output-response", record.key]);
    if (
      !(await this.ledger.claim("reaction", claimKey, {
        outputCardKey: record.key,
        actor,
        response,
      }))
    )
      return false;
    try {
      await this.host.submit(binding, spec, response, actor.operatorOpenId);
    } catch {
      await this.ledger.set("reaction", claimKey, "uncertain", { outputCardKey: record.key });
      return false;
    }
    await this.ledger.set("reaction", claimKey, "complete", { outputCardKey: record.key });
    await this.ledger.set("output-card", record.key, "complete", {
      ...record.data,
      response,
      operatorOpenId: actor.operatorOpenId,
    });
    await this.host.patch(binding, actor.messageId, renderOutputCard(spec, true));
    return true;
  }
}
