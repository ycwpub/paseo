import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  nativeLarkConfigSchema,
  nativeRecoveryCardSchema,
  type NativeLarkConfig,
  type NativeLarkEvent,
  type NativeRecoveryCard,
} from "@getpaseo/plugin/server";
import { StoreOperations, readOptionalFile } from "../../async-storage.js";
import { writePrivateFileAtomic } from "../../../private-files.js";
import { withLarkSourceBadge, type LarkOutputBinding } from "./output.js";
import type { LarkCardAction, LarkCardActionResult } from "../lark-transport-types.js";

const Target = z.object({
  botId: z.string(),
  appId: z.string(),
  receiveId: z.string(),
  receiveIdType: z.enum(["open_id", "chat_id"]),
  operatorOpenId: z.string().nullable(),
  fingerprint: z.string(),
  route: z.enum(["handover", "fallback"]).default("handover"),
});
type Target = z.infer<typeof Target>;
const Receipt = z.object({
  target: Target,
  nonce: z.string(),
  messageId: z.string().nullable(),
  chatId: z.string().nullable(),
  hash: z.string(),
  state: z.enum(["sending", "sent", "uncertain", "rejected"]),
  record: nativeRecoveryCardSchema.optional(),
  config: nativeLarkConfigSchema,
  decision: z.enum(["resume", "dismiss"]).optional(),
  rejectedTargets: z.array(z.string()).default([]),
});
const State = z.object({ receipts: z.record(z.string(), Receipt) });
interface NativeBot {
  id: string;
  appId: string;
  fingerprint: string;
  enabled: boolean;
  owners: string[];
  operators?: string[];
}
export interface NativeWorkbenchLarkDependencies {
  bots(): NativeBot[];
  binding(agentId: string): Promise<LarkOutputBinding | null>;
  source(agentId: string): Promise<{ source: string; originalChatId: string | null }>;
  appOwner?(botId: string): Promise<string | null>;
  send(
    target: Target,
    card: Record<string, unknown>,
    uuid: string,
  ): Promise<{ messageId: string; chatId: string }>;
  patch(target: Target, messageId: string, card: Record<string, unknown>): Promise<void>;
  invoke(pluginId: string, method: string, input: unknown): Promise<unknown>;
}
const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const escape = (text: string) => text.replace(/[<>]/g, "").slice(0, 4000);
const targetKey = (target: Target) =>
  digest([target.botId, target.fingerprint, target.receiveIdType, target.receiveId]);
function statusRank(status: NativeRecoveryCard["status"]): number {
  if (["scheduled", "pending_confirm"].includes(status)) return 0;
  return status === "dispatching" ? 1 : 2;
}
function receiveType(config: NativeLarkConfig): Target["receiveIdType"] {
  if (config.mode === "chat") return "chat_id";
  return config.mode === "direct_user" ? "open_id" : config.fallbackReceiveIdType;
}
function notificationTemplate(event: NativeLarkEvent): string {
  if (event.kind === "failed") return "red";
  if (event.kind === "waiting_approval" || event.ask) return "orange";
  return event.kind === "notify" || event.kind === "canceled" ? "blue" : "green";
}
export class NativeLarkRejected extends Error {}

/** Native bot delivery receipts and callback authority. No plugin-provided identity is trusted. */
export class NativeWorkbenchLark {
  private readonly operations = new StoreOperations();
  constructor(
    private readonly file: string,
    private readonly host: NativeWorkbenchLarkDependencies,
  ) {}
  private async state(): Promise<z.infer<typeof State>> {
    const raw = await readOptionalFile(this.file);
    return raw === null ? { receipts: {} } : State.parse(JSON.parse(raw));
  }
  private async save(state: z.infer<typeof State>) {
    await writePrivateFileAtomic(this.file, JSON.stringify(state));
  }
  private async fallback(
    config: NativeLarkConfig,
    bot: NativeBot,
    binding: LarkOutputBinding | null,
  ): Promise<Target | null> {
    let receiveId = config.fallbackReceiveId.trim();
    let type = receiveType(config);
    let operator: string | null;
    if (receiveId) {
      operator =
        type === "open_id"
          ? receiveId
          : (binding?.operatorOpenId ??
            bot.owners[0] ??
            (await this.host.appOwner?.(bot.id)) ??
            null);
    } else {
      if (config.mode === "chat") return null;
      operator = bot.owners[0] ?? (await this.host.appOwner?.(bot.id)) ?? null;
      if (!operator) return null;
      receiveId = operator;
      type = "open_id";
    }
    return {
      botId: bot.id,
      appId: bot.appId,
      receiveId,
      receiveIdType: type,
      operatorOpenId: operator,
      fingerprint: bot.fingerprint,
      route: "fallback",
    };
  }
  private async targets(config: NativeLarkConfig, agentId: string): Promise<Target[]> {
    const bots = this.host
      .bots()
      .filter((bot) => bot.enabled && (!config.appId || bot.appId === config.appId));
    const binding = agentId ? await this.host.binding(agentId) : null;
    const selected = binding
      ? bots.find((bot) => bot.id === binding.botId && bot.appId === binding.appId)
      : undefined;
    let bot = selected;
    if (!bot && bots.length === 1) bot = bots[0];
    if (!bot) return [];
    const source = agentId
      ? await this.host.source(agentId)
      : { source: "web", originalChatId: null };
    const candidates: Target[] = [];
    if (config.mode === "auto_handover_then_fallback" && selected && binding)
      candidates.push({
        botId: bot.id,
        appId: bot.appId,
        receiveId: binding.chatId,
        receiveIdType: "chat_id",
        operatorOpenId: binding.operatorOpenId ?? null,
        fingerprint: bot.fingerprint,
        route: "handover",
      });
    const fallback = await this.fallback(config, bot, binding);
    if (fallback) candidates.push(fallback);
    return [
      ...new Map(
        candidates
          .filter(
            (item) =>
              !(
                config.skipOriginalLarkChat &&
                item.receiveIdType === "chat_id" &&
                item.receiveId === source.originalChatId
              ),
          )
          .map((item) => [`${item.receiveIdType}:${item.receiveId}`, item]),
      ).values(),
    ];
  }
  private current(target: Target): boolean {
    return this.host
      .bots()
      .some(
        (bot) =>
          bot.id === target.botId &&
          bot.enabled &&
          bot.appId === target.appId &&
          bot.fingerprint === target.fingerprint,
      );
  }
  private async authorized(target: Target, agentId: string): Promise<boolean> {
    if (!this.current(target) || !target.operatorOpenId) return false;
    const binding = await this.host.binding(agentId);
    const bot = this.host.bots().find((item) => item.id === target.botId);
    const bound = Boolean(
      binding &&
      (bot?.owners.includes(target.operatorOpenId) ||
        bot?.operators?.includes(target.operatorOpenId)) &&
      binding.botId === target.botId &&
      binding.appId === target.appId &&
      binding.operatorOpenId === target.operatorOpenId,
    );
    // A handover chat loses its authority when unbound, even if its old operator owns the bot.
    if (target.route === "handover") return bound && binding?.chatId === target.receiveId;
    if (bound) return true;
    return Boolean(
      bot?.owners.includes(target.operatorOpenId) ||
      (await this.host.appOwner?.(target.botId)) === target.operatorOpenId,
    );
  }
  private async card(
    record: NativeRecoveryCard,
    target: Target,
    nonce: string,
  ): Promise<Record<string, unknown>> {
    const pending = record.status === "pending_confirm" || record.status === "scheduled";
    const source = await this.host.source(record.agentId);
    return withLarkSourceBadge(
      {
        schema: "2.0",
        header: {
          template: pending ? "orange" : "blue",
          title: { tag: "plain_text", content: `Paseo recovery · ${record.status}` },
        },
        body: {
          elements: [
            {
              tag: "markdown",
              content: `Source: ${escape(source.source)} · ${escape(record.agentId)} · turn ${escape(record.turnId)}`,
            },
            {
              tag: "markdown",
              content: `${new Date(record.interruptedAt).toISOString()} · attempt ${record.attempt + 1}\n${escape(record.prompt)}${record.reason ? `\n${escape(record.reason)}` : ""}`,
            },
            ...(pending
              ? [
                  {
                    tag: "column_set",
                    columns: (["resume", "dismiss"] as const).map((action) => ({
                      tag: "column",
                      width: "weighted",
                      weight: 1,
                      elements: [
                        {
                          tag: "button",
                          text: {
                            tag: "plain_text",
                            content: action === "resume" ? "Resume" : "Dismiss",
                          },
                          value: { kind: "agent_dock_recovery", id: record.id, nonce, action },
                        },
                      ],
                    })),
                  },
                ]
              : []),
          ],
        },
      },
      source.source,
      target.operatorOpenId ?? undefined,
    );
  }
  async notify(
    config: NativeLarkConfig,
    event: NativeLarkEvent,
  ): Promise<{ ok: boolean; detail?: string; error?: string }> {
    if (!config.enabled) return { ok: false, detail: "disabled" };
    const targets = await this.targets(config, event.agentId);
    for (const target of targets) {
      const source = await this.host.source(event.agentId);
      const card = withLarkSourceBadge(
        {
          schema: "2.0",
          header: {
            template: notificationTemplate(event),
            title: {
              tag: "plain_text",
              content: `${event.title} · ${event.kind}${event.batchCount > 1 ? ` · ${event.batchCount} tasks` : ""}`,
            },
          },
          body: {
            elements: [
              {
                tag: "markdown",
                content: `Source: ${escape(source.source)} · ${escape(event.origin)} · ${escape(event.agentId)}`,
              },
              ...(config.includeSummary ? [{ tag: "markdown", content: escape(event.text) }] : []),
              ...(event.durationMs
                ? [{ tag: "markdown", content: `${Math.round(event.durationMs / 1000)}s` }]
                : []),
            ],
          },
        },
        source.source,
        target.operatorOpenId ?? undefined,
      );
      const result = await this.deliver(`notify:${event.id}`, target, card, config);
      if (result.ok || result.detail === "uncertain") return result;
    }
    return {
      ok: false,
      detail: targets.length ? "all_targets_failed" : "no_target_or_original_chat_suppressed",
    };
  }
  private async deliver(
    key: string,
    target: Target,
    card: Record<string, unknown>,
    config: NativeLarkConfig,
    record?: NativeRecoveryCard,
  ): Promise<{ ok: boolean; detail: string }> {
    return this.operations.run(async () => {
      const state = await this.state();
      const previous = state.receipts[key];
      if (previous && previous.state !== "rejected")
        return {
          ok: previous.state === "sent",
          detail: previous.state === "sent" ? "deduplicated" : "uncertain",
        };
      const rejectedTargets = previous?.rejectedTargets ?? [];
      if (
        rejectedTargets.includes(targetKey(target)) ||
        (previous?.state === "rejected" && targetKey(previous.target) === targetKey(target))
      )
        return { ok: false, detail: "rejected" };
      if (!this.current(target)) return { ok: false, detail: "credentials_changed" };
      const nonce = randomUUID();
      const content = record ? await this.card(record, target, nonce) : card;
      state.receipts[key] = {
        target,
        nonce,
        messageId: null,
        chatId: null,
        hash: digest(content),
        state: "sending",
        config,
        rejectedTargets,
        ...(record ? { record } : {}),
      };
      await this.save(state);
      try {
        const result = await this.host.send(
          target,
          content,
          digest([key, target.receiveId]).slice(0, 32),
        );
        state.receipts[key]!.messageId = result.messageId;
        state.receipts[key]!.chatId = result.chatId;
        state.receipts[key]!.state = "sent";
        await this.save(state);
        return { ok: true, detail: `${target.receiveIdType}:${target.receiveId}` };
      } catch (error) {
        // A lost network acknowledgement is not permission to send to a second target.
        state.receipts[key]!.state = error instanceof NativeLarkRejected ? "rejected" : "uncertain";
        if (error instanceof NativeLarkRejected)
          state.receipts[key]!.rejectedTargets.push(targetKey(target));
        await this.save(state);
        return { ok: false, detail: state.receipts[key]!.state };
      }
    });
  }
  async sync(config: NativeLarkConfig, records: NativeRecoveryCard[]): Promise<void> {
    for (const record of records) {
      const key = `recovery:${record.id}`;
      const receipt = (await this.state()).receipts[key];
      if (!receipt || receipt.state === "rejected") {
        if (!config.enabled || !["scheduled", "pending_confirm"].includes(record.status)) continue;
        for (const target of await this.targets(config, record.agentId)) {
          if (!(await this.authorized(target, record.agentId))) continue;
          const result = await this.deliver(key, target, {}, config, record);
          if (result.ok || result.detail === "uncertain") break;
        }
        continue;
      }
      await this.operations.run(async () => {
        const state = await this.state();
        const current = state.receipts[key]!;
        const previous = current.record;
        // Concurrent audit/dispatch snapshots must not restore actionable buttons after a decision.
        if (
          !previous ||
          statusRank(record.status) > statusRank(previous.status) ||
          (statusRank(record.status) === statusRank(previous.status) &&
            (statusRank(record.status) === 0 || record.status === previous.status))
        )
          current.record = record;
        current.config = config;
        // Persist authoritative status before an external patch, whose acknowledgement may be lost.
        await this.save(state);
        if (!current.messageId || !this.current(current.target)) {
          await this.save(state);
          return;
        }
        const card = await this.card(current.record!, current.target, current.nonce);
        const hash = digest(card);
        if (hash !== current.hash) {
          await this.host.patch(current.target, current.messageId, card);
          current.hash = hash;
        }
        await this.save(state);
      });
    }
  }
  async action(botId: string, action: LarkCardAction): Promise<LarkCardActionResult> {
    const denied: LarkCardActionResult = {
      toast: { type: "error", content: "Recovery card is unavailable or unauthorized" },
    };
    const input = z
      .object({ id: z.string(), nonce: z.string(), action: z.enum(["resume", "dismiss"]) })
      .safeParse(action.value);
    if (!input.success) return denied;
    const key = `recovery:${input.data.id}`;
    const receipt = (await this.state()).receipts[key];
    if (
      !receipt?.record ||
      receipt.state !== "sent" ||
      receipt.nonce !== input.data.nonce ||
      receipt.target.botId !== botId ||
      receipt.target.appId !== action.appId ||
      receipt.messageId !== action.messageId ||
      receipt.chatId !== action.chatId ||
      receipt.target.operatorOpenId !== action.userOpenId ||
      !(await this.authorized(receipt.target, receipt.record.agentId))
    )
      return denied;
    if (receipt.target.receiveIdType === "open_id") {
      // Bind a DM callback to the actual chat on first authenticated callback.
      if (!action.chatId) return denied;
    }
    const claimed = await this.operations.run(async () => {
      const state = await this.state();
      const current = state.receipts[key]!;
      if (
        current.decision ||
        !current.config.enabled ||
        !current.record ||
        !["scheduled", "pending_confirm"].includes(current.record.status)
      )
        return false;
      current.decision = input.data.action;
      await this.save(state);
      return true;
    });
    if (!claimed)
      return { toast: { type: "info", content: "Recovery decision was already handled" } };
    try {
      const response = await this.host.invoke("agent-dock-workbench", "recovery.decide", {
        id: input.data.id,
        action: input.data.action,
      });
      const parsed = z.object({ records: z.array(nativeRecoveryCardSchema) }).parse(response);
      await this.sync(receipt.config, parsed.records);
      const current = (await this.state()).receipts[key];
      return {
        toast: { type: "success", content: "Recovery decision recorded" },
        ...(current?.record
          ? {
              card: {
                type: "raw" as const,
                data: await this.card(current.record, current.target, current.nonce),
              },
            }
          : {}),
      };
    } catch {
      return {
        toast: {
          type: "error",
          content: "Decision result is uncertain; inspect Paseo before retrying",
        },
      };
    }
  }
}
