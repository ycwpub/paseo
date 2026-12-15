import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { LarkTaskIdentitySnapshot } from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import type { LarkUserCredentials } from "./user-session/types.js";
import { LarkUserStore } from "./user-session/store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import {
  createPersonalAgentHistoryTransport,
  resolvePersonalAgentHistoryScope,
} from "./lark-personal-agent-history.js";
import { isLarkHistoryAuthorizationFailure } from "./lark-invocation-history.js";

import {
  PersonalTaskHistoryBindingSchema,
  type PersonalTaskHistoryBinding,
} from "./lark-personal-task-history-binding.js";
export type { PersonalTaskHistoryBinding } from "./lark-personal-task-history-binding.js";
interface TaskAuthority {
  id: string;
  modeId?: string;
  processorId?: string;
  agentId?: string | null;
  status?: string;
  chatId: string;
  messageId: string;
  identity?: LarkTaskIdentitySnapshot;
  rawMessage?: unknown;
  hidden?: boolean;
}
function sourceFingerprint(task: TaskAuthority) {
  return createHash("sha256")
    .update(JSON.stringify([task.chatId, task.messageId, task.rawMessage ?? null]))
    .digest("hex");
}
export function personalTaskHistoryBinding(
  kind: PersonalTaskHistoryBinding["kind"],
  task: TaskAuthority,
): PersonalTaskHistoryBinding {
  const identity = task.identity;
  if (identity?.read.type !== "user") throw new Error("个人任务读取身份不可用");
  return PersonalTaskHistoryBindingSchema.parse({
    kind,
    taskId: task.id,
    configId: kind === "substitute" ? task.modeId : task.processorId,
    configUpdatedAt: identity.configUpdatedAt,
    accountId: identity.read.accountId,
    accountVersion: identity.readAccountVersion,
    userId: identity.readUserId,
    region: identity.readRegion,
    sourceFingerprint: sourceFingerprint(task),
  });
}
export function assertPersonalTaskHistoryAuthority(
  binding: PersonalTaskHistoryBinding,
  task: TaskAuthority | null,
  config: { id: string; enabled: boolean; updatedAt: string } | null,
  account: { id: string; version: number; userId: string; region: string; state: string } | null,
  context: { agentId: string | null; chatId: string; messageId: string },
) {
  if (
    !task ||
    task.hidden ||
    ["cancelled", "paused", "skipped", "failed", "unknown"].includes(task.status ?? "") ||
    task.agentId !== context.agentId ||
    task.chatId !== context.chatId ||
    task.messageId !== context.messageId ||
    !config?.enabled ||
    config.id !== binding.configId ||
    config.updatedAt !== binding.configUpdatedAt ||
    JSON.stringify(personalTaskHistoryBinding(binding.kind, task)) !== JSON.stringify(binding)
  )
    throw new Error("个人历史任务或配置已失效");
  if (
    !account ||
    account.id !== binding.accountId ||
    account.version !== binding.accountVersion ||
    account.userId !== binding.userId ||
    account.region !== binding.region ||
    ["disconnected", "expired"].includes(account.state)
  )
    throw new Error("个人历史读取身份已变更");
}

/** Read durable task state directly: daemon store.open recovers running tasks and writes them. */
async function authority(home: string, binding: PersonalTaskHistoryBinding) {
  const substitute = binding.kind === "substitute";
  const read = async (name: string) =>
    JSON.parse(await readFile(path.join(home, "channels", name), "utf8")) as Record<
      string,
      unknown
    >;
  const tasks = await read(
    substitute ? "lark-substitute-tasks.json" : "lark-group-processor-tasks.json",
  );
  const configs = await read(
    substitute ? "lark-substitute-modes.json" : "lark-group-processors.json",
  );
  const task = z
    .object({ tasks: z.array(z.object({ id: z.string() }).passthrough()) })
    .parse(tasks)
    .tasks.find((t) => t.id === binding.taskId) as unknown as TaskAuthority | undefined;
  const entries = configs[substitute ? "modes" : "processors"];
  const config = z
    .array(z.object({ id: z.string(), enabled: z.boolean(), updatedAt: z.string() }))
    .parse(entries)
    .find((c) => c.id === binding.configId);
  return { task: task ?? null, config: config ?? null };
}
export async function readPersonalTaskHistoryTransport(
  home: string,
  context: LarkInvocationContext,
  factory: (credentials: LarkUserCredentials) => LarkProtocolClientLike,
) {
  const binding = context.personalTask!;
  const users = new LarkUserStore(home);
  const assertActive = async () => {
    await users.loadReadOnly();
    const { task, config } = await authority(home, binding);
    assertPersonalTaskHistoryAuthority(
      binding,
      task,
      config,
      users.account(binding.accountId) ?? null,
      context,
    );
    const credentials = users.credentials(binding.accountId);
    if (
      !credentials ||
      credentials.userId !== binding.userId ||
      credentials.region !== binding.region
    )
      throw new Error("个人账号已退出或身份已变更");
    return credentials;
  };
  const client = factory(await assertActive());
  try {
    let source: LarkIncomingMessage | undefined;
    try {
      source = (await client.messagesByIds?.([context.messageId]))?.find(
        (m) => m.messageId === context.messageId,
      );
    } catch (error) {
      if (isLarkHistoryAuthorizationFailure(error)) throw error;
      // The bound task supplies the immutable source when optional hydration fails.
    }
    await assertActive();
    if (source && source.chatId !== context.chatId) throw new Error("个人任务源群已变更");
    const anchor: LarkIncomingMessage = source ?? {
      messageId: context.messageId,
      chatId: context.chatId,
      fromId: context.userId ?? "",
      type: 4,
      chatType: 2,
      content: "",
      rootId: context.rootMessageId ?? "",
      parentId: context.parentMessageId ?? "",
      threadId: context.threadId ?? "",
      position: 0,
      createTime: context.beforeTime ?? 0,
      cid: "",
      atMe: false,
      atUserIds: [],
      raw: { paseoHistoryPlaceholder: true },
    };
    const defaultScope = source
      ? await resolvePersonalAgentHistoryScope(client, source)
      : undefined;
    await assertActive();
    return {
      transport: createPersonalAgentHistoryTransport(client, anchor, async () => {
        await assertActive();
      }),
      defaultScope,
      assertCurrent: assertActive,
      close: () => client.stop(),
    };
  } catch (error) {
    await client.stop();
    throw error;
  }
}
