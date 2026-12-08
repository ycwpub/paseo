import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";

/**
 * B12 按人独立会话 —— lane 绑定与冻结 actor。
 *
 * 一个 lane 由 channel/bot/chat/thread/principal/policy epoch 唯一标识。群级策略在
 * shared 与 per-person 间显式选择；任何策略或目录策略变更都会递增 policy epoch 并
 * 使该群所有旧 lane 绑定失效，切换回来也不会复活旧上下文。真人 principal 优先可信
 * union ID，其次 app+open ID；机器人 principal 与授权真人代理身份保持独立，不会把
 * 机器人消息归入真人 lane。首次 materialization 串行单飞，admission 严格 FIFO 有界；
 * 首个入站 speaker 被冻结为 lane actor，后续 speaker 不会替换它。队列/Agent/输出/
 * 目录策略按 lane 冻结，共享目录必须显式选择。
 */

const CHANNEL = "lark";
const SHARED_PRINCIPAL_KEY = "shared";

export type LarkLaneActorKind = "human" | "bot";
export type LarkLanePolicy = "shared" | "per-person";
export type LarkLaneDirectoryPolicy = "isolated" | "shared";

export interface LarkLanePrincipalInput {
  unionId: string | null;
  openId: string | null;
  appId: string;
  kind: LarkLaneActorKind;
}

export interface LarkLanePrincipal {
  key: string;
  unionId: string | null;
  openId: string | null;
  appId: string;
  kind: LarkLaneActorKind;
}

export interface LarkLaneActor {
  principal: LarkLanePrincipal;
  displayName: string | null;
}

export interface LarkLaneAdmitInput {
  botId: string;
  chatId: string;
  threadId: string;
  actor: LarkLaneActor;
}

export interface LarkLanePolicyRecord {
  botId: string;
  chatId: string;
  policy: LarkLanePolicy;
  epoch: number;
  directoryPolicy: LarkLaneDirectoryPolicy;
}

export interface LarkLaneBinding {
  laneId: string;
  channel: string;
  botId: string;
  chatId: string;
  threadId: string;
  principalKey: string;
  policy: LarkLanePolicy;
  policyEpoch: number;
  directoryPolicy: LarkLaneDirectoryPolicy;
  actor: LarkLaneActor;
  agentId: string | null;
  createdAt: number;
  updatedAt: number;
}

const ActorSchema = z.object({
  principal: z.object({
    key: z.string().min(1),
    unionId: z.string().nullable(),
    openId: z.string().nullable(),
    appId: z.string(),
    kind: z.enum(["human", "bot"]),
  }),
  displayName: z.string().nullable(),
});

const PolicySchema = z.object({
  botId: z.string().min(1),
  chatId: z.string().min(1),
  policy: z.enum(["shared", "per-person"]),
  epoch: z.number().int().positive(),
  directoryPolicy: z.enum(["isolated", "shared"]),
});

const BindingSchema = z.object({
  laneId: z.string().min(1),
  channel: z.literal(CHANNEL),
  botId: z.string().min(1),
  chatId: z.string().min(1),
  // threadId is "" for a top-level chat message with no topic thread; only the
  // key's other segments require a non-empty value.
  threadId: z.string(),
  principalKey: z.string().min(1),
  policy: z.enum(["shared", "per-person"]),
  policyEpoch: z.number().int().positive(),
  directoryPolicy: z.enum(["isolated", "shared"]),
  actor: ActorSchema,
  agentId: z.string().nullable(),
  createdAt: z.number().finite().nonnegative(),
  updatedAt: z.number().finite().nonnegative(),
});

const StoreSchema = z.object({
  version: z.literal(1),
  policies: z.array(PolicySchema).max(5000),
  bindings: z.array(BindingSchema).max(5000),
});

export function resolveLarkLanePrincipal(input: LarkLanePrincipalInput): LarkLanePrincipal {
  const appId = input.appId?.trim() ?? "";
  const unionId = trimToNull(input.unionId);
  const openId = trimToNull(input.openId);
  if (input.kind === "bot") {
    const botIdentity = openId ?? unionId ?? "";
    return { key: `bot:${appId}:${botIdentity}`, unionId, openId, appId, kind: "bot" };
  }
  let key: string;
  if (unionId) {
    key = `union:${unionId}`;
  } else if (openId) {
    key = `app:${appId}:${openId}`;
  } else {
    key = `anonymous:${appId}`;
  }
  return { key, unionId, openId, appId, kind: "human" };
}

function trimToNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function policyKey(botId: string, chatId: string): string {
  return `${botId}\n${chatId}`;
}

function laneKey(
  botId: string,
  chatId: string,
  threadId: string,
  principalKey: string,
  epoch: number,
): string {
  return `${CHANNEL}\n${botId}\n${chatId}\n${threadId}\n${principalKey}\n${epoch}`;
}

function defaultPolicyRecord(botId: string, chatId: string): LarkLanePolicyRecord {
  return {
    botId,
    chatId,
    policy: "shared",
    epoch: 1,
    directoryPolicy: "isolated",
  };
}

/** One daemon owner per lane ledger. Durable lane binding, policy epoch, and frozen actor. */
export class LarkLaneService {
  private readonly filePath: string;
  private readonly policies = new Map<string, LarkLanePolicyRecord>();
  private readonly bindings = new Map<string, LarkLaneBinding>();
  private readonly admissions = new Map<string, Promise<LarkLaneBinding>>();
  private materializationTail: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  private readonly maxBindings: number;
  private readonly maxAdmissions: number;
  private readonly maxPolicies: number;

  constructor(options: {
    filePath: string;
    now?: () => number;
    maxBindings?: number;
    maxAdmissions?: number;
    maxPolicies?: number;
  }) {
    this.filePath = options.filePath;
    this.now = options.now ?? Date.now;
    this.maxBindings = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxBindings ?? 5000);
    this.maxAdmissions = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxAdmissions ?? 5000);
    this.maxPolicies = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxPolicies ?? 5000);
    if (existsSync(this.filePath)) {
      ensurePrivateFile(this.filePath);
      const stored = StoreSchema.parse(JSON.parse(readFileSync(this.filePath, "utf8")));
      for (const policy of stored.policies) {
        this.policies.set(policyKey(policy.botId, policy.chatId), policy);
      }
      for (const binding of stored.bindings) {
        this.bindings.set(
          laneKey(
            binding.botId,
            binding.chatId,
            binding.threadId,
            binding.principalKey,
            binding.policyEpoch,
          ),
          binding,
        );
      }
    }
  }

  getFilePath(): string {
    return this.filePath;
  }

  getPolicy(botId: string, chatId: string): LarkLanePolicyRecord {
    return {
      ...(this.policies.get(policyKey(botId, chatId)) ?? defaultPolicyRecord(botId, chatId)),
    };
  }

  /** Explicit group-level policy/directory choice. Any change bumps the epoch and invalidates old lanes. */
  setPolicy(
    botId: string,
    chatId: string,
    policy: LarkLanePolicy,
    directoryPolicy: LarkLaneDirectoryPolicy,
  ): LarkLanePolicyRecord {
    const key = policyKey(botId, chatId);
    const stored = this.policies.get(key);
    const existing = stored ?? defaultPolicyRecord(botId, chatId);
    if (existing.policy === policy && existing.directoryPolicy === directoryPolicy) {
      return { ...existing };
    }
    if (!stored && this.policies.size >= this.maxPolicies) {
      throw new Error("Lark lane policy limit reached");
    }
    const record: LarkLanePolicyRecord = {
      botId,
      chatId,
      policy,
      epoch: existing.epoch + 1,
      directoryPolicy,
    };
    this.policies.set(key, record);
    for (const [laneId, binding] of this.bindings) {
      if (binding.botId === botId && binding.chatId === chatId) {
        this.bindings.delete(laneId);
      }
    }
    this.persist();
    return { ...record };
  }

  /**
   * FIFO admission before Agent lookup/create. Concurrent first messages for the same
   * lane single-flight onto one materialization; materializations happen strictly in
   * admission order. The initiating actor is frozen and never replaced by later speakers.
   */
  async admit(input: LarkLaneAdmitInput): Promise<LarkLaneBinding> {
    const policy = this.getPolicy(input.botId, input.chatId);
    const principalKey =
      policy.policy === "shared" ? SHARED_PRINCIPAL_KEY : input.actor.principal.key;
    const key = laneKey(input.botId, input.chatId, input.threadId, principalKey, policy.epoch);
    const existing = this.bindings.get(key);
    if (existing) return { ...existing };
    const inflight = this.admissions.get(key);
    if (inflight) return inflight;
    if (this.admissions.size >= this.maxAdmissions) {
      throw new Error("Lark lane admission limit reached");
    }
    const task = this.materializationTail.then(() => {
      const after = this.bindings.get(key);
      if (after) return { ...after };
      return this.materialize(input, policy, principalKey, key);
    });
    this.materializationTail = task.then(
      () => undefined,
      () => undefined,
    );
    this.admissions.set(key, task);
    void task
      .finally(() => {
        if (this.admissions.get(key) === task) this.admissions.delete(key);
      })
      .catch(() => {});
    return task;
  }

  findBinding(
    botId: string,
    chatId: string,
    threadId: string,
    principal: LarkLanePrincipal,
  ): LarkLaneBinding | null {
    const policy = this.getPolicy(botId, chatId);
    const principalKey = policy.policy === "shared" ? SHARED_PRINCIPAL_KEY : principal.key;
    const key = laneKey(botId, chatId, threadId, principalKey, policy.epoch);
    const binding = this.bindings.get(key);
    return binding ? { ...binding } : null;
  }

  getBinding(laneId: string): LarkLaneBinding | null {
    for (const binding of this.bindings.values()) {
      if (binding.laneId === laneId) return { ...binding };
    }
    return null;
  }

  /** Frozen actor for a lane; never replaced by later speakers. */
  getFrozenActor(laneId: string): LarkLaneActor | null {
    const binding = this.getBinding(laneId);
    return binding ? { ...binding.actor } : null;
  }

  listBindings(botId: string, chatId: string): LarkLaneBinding[] {
    const result: LarkLaneBinding[] = [];
    for (const binding of this.bindings.values()) {
      if (binding.botId === botId && binding.chatId === chatId) {
        result.push({ ...binding });
      }
    }
    return result;
  }

  /** Bind the lane's Agent/output after admission. Frozen per lane. */
  bindAgent(laneId: string, agentId: string): LarkLaneBinding {
    const entry = this.findBindingEntry(laneId);
    if (!entry) throw new Error("Lark lane not found");
    const [, binding] = entry;
    binding.agentId = agentId;
    binding.updatedAt = this.now();
    this.persist();
    return { ...binding };
  }

  private materialize(
    input: LarkLaneAdmitInput,
    policy: LarkLanePolicyRecord,
    principalKey: string,
    key: string,
  ): LarkLaneBinding {
    if (this.bindings.size >= this.maxBindings) {
      throw new Error("Lark lane binding limit reached");
    }
    const now = this.now();
    const binding: LarkLaneBinding = {
      laneId: randomUUID(),
      channel: CHANNEL,
      botId: input.botId,
      chatId: input.chatId,
      threadId: input.threadId,
      principalKey,
      policy: policy.policy,
      policyEpoch: policy.epoch,
      directoryPolicy: policy.directoryPolicy,
      actor: {
        principal: { ...input.actor.principal },
        displayName: input.actor.displayName,
      },
      agentId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.bindings.set(key, binding);
    this.persist();
    return { ...binding };
  }

  private findBindingEntry(laneId: string): [string, LarkLaneBinding] | null {
    for (const entry of this.bindings.entries()) {
      if (entry[1].laneId === laneId) return entry;
    }
    return null;
  }

  private persist(): void {
    writePrivateFileAtomicSync(
      this.filePath,
      JSON.stringify({
        version: 1,
        policies: [...this.policies.values()],
        bindings: [...this.bindings.values()],
      }),
    );
  }
}
