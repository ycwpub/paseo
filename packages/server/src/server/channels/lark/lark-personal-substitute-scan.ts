import {
  getLarkSubstituteGroupScan,
  type LarkSubstituteMode,
  type LarkSubstituteTaskScanRange,
} from "@getpaseo/protocol/messages";
import { getLarkAudienceRuleTree } from "@getpaseo/protocol/channel/lark/rule-tree";
import { getLarkRuleTreeChatIds } from "@getpaseo/protocol/channel/lark/trigger-rules";
import type { LarkAvailableChat, LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { readPersonalTaskHistory, taskAuthorityConfig } from "./lark-task-identity-adapter.js";
import { personalScanChatMayMatch } from "./lark-personal-scan-scope.js";

export interface PersonalSubstituteScanProgress {
  stage: "directory" | "messages";
  processed: number;
  total: number;
  pages?: number;
}
export interface PersonalSubstituteScanInput {
  mode: LarkSubstituteMode;
  client: LarkProtocolClientLike;
  now: number;
  ownerId: string;
  range?: LarkSubstituteTaskScanRange;
  kind?: "private" | "group";
  signal?: AbortSignal;
  progress?: (progress: PersonalSubstituteScanProgress) => void;
  current: () => boolean;
  excludes: (event: NormalizedLarkMessageEvent) => boolean;
  admit: (event: NormalizedLarkMessageEvent) => Promise<unknown>;
}

export async function scanPersonalSubstitute(input: PersonalSubstituteScanInput): Promise<void> {
  const { client, now } = input;
  const failureController = new AbortController();
  const signal = input.signal
    ? AbortSignal.any([input.signal, failureController.signal])
    : failureController.signal;
  const mode = taskAuthorityConfig(input.mode);
  const group = getLarkSubstituteGroupScan(mode);
  const privateEnabled = mode.privateScan.enabled && input.kind !== "group";
  const groupEnabled = group.enabled && input.kind !== "private";
  if (!privateEnabled && !groupEnabled) return;
  const check = () => {
    signal?.throwIfAborted();
    if (!input.current()) throw new Error("替身配置已变化，扫描已停止");
  };
  check();
  const allow = getLarkAudienceRuleTree(mode, "allow");
  const deny = getLarkAudienceRuleTree(mode, "deny");
  const ids = getLarkRuleTreeChatIds(allow);
  if (ids?.length === 0) return;
  const lookback =
    input.range?.lookbackMinutes ??
    Math.max(
      privateEnabled ? mode.privateScan.lookbackMinutes : 0,
      groupEnabled ? group.lookbackMinutes : 0,
    );
  input.progress?.({ stage: "directory", processed: 0, total: 0 });
  const discovered = await discoverScanChats(input, ids, privateEnabled, lookback, signal, check);
  check();
  const chats = discovered.filter(
    (chat) =>
      (chat.type === 1 ? privateEnabled : groupEnabled) &&
      (!ids || ids.includes(chat.id)) &&
      // Expanded task lists also record rejected users; preserve those admissions.
      ((mode.taskListScope && mode.taskListScope !== "processed") ||
        personalScanChatMayMatch(allow, deny, chat)),
  );
  let next = 0,
    processed = 0;
  const failures: unknown[] = [];
  input.progress?.({ stage: "messages", processed, total: chats.length });
  await Promise.all(
    Array.from({ length: Math.min(3, chats.length) }, async () => {
      while (next < chats.length && failures.length === 0) {
        const chat = chats[next++]!;
        try {
          check();
          const scan = chat.type === 1 ? mode.privateScan : group;
          const start = new Date(
            now - (input.range?.lookbackMinutes ?? scan.lookbackMinutes) * 60000,
          );
          const end =
            now - (input.range?.excludeRecentMinutes ?? scan.excludeRecentMinutes) * 60000;
          // Private replies are assessed across the whole conversation, through now.
          // Selecting the first message's thread would reread history and miss other replies.
          const history = await readPersonalTaskHistory(
            client,
            chat.id,
            { start, end: new Date(chat.type === 1 ? now : end) },
            { signal, all: true },
          );
          check();
          for (const event of history) {
            check();
            if (event.createTime! > end || input.excludes(event)) continue;
            if (
              chat.type === 1 &&
              history.some(
                (reply) => reply.openId === input.ownerId && reply.createTime! >= event.createTime!,
              )
            )
              continue;
            await input.admit({ ...event, topicName: chat.name });
          }
          input.progress?.({ stage: "messages", processed: ++processed, total: chats.length });
        } catch (error) {
          failures.push(error);
          failureController.abort(error);
        }
      }
    }),
  );
  if (failures.length) throw failures[0];
}

async function discoverScanChats(
  input: PersonalSubstituteScanInput,
  ids: string[] | null,
  privateEnabled: boolean,
  lookback: number,
  signal: AbortSignal,
  check: () => void,
): Promise<LarkAvailableChat[]> {
  const { client, now } = input;
  let discovered: LarkAvailableChat[];
  if (ids && client.lookup) {
    discovered = [];
    for (let offset = 0; offset < ids.length; offset += 50) {
      check();
      const batch = ids.slice(offset, offset + 50);
      const result = await client.lookup(batch, [], signal);
      check();
      for (const id of batch) {
        const chat = result.chats.get(id);
        if (!chat) throw new Error("指定会话详情未读取成功，请重试");
        discovered.push({ ...chat, updateTime: 0 });
      }
      input.progress?.({ stage: "directory", processed: discovered.length, total: ids.length });
    }
  } else {
    if (!client.listChats) throw new Error("个人连接不支持会话扫描");
    // A chat active after the end of a historical window can still contain its messages.
    discovered = await client.listChats(
      {
        startTime: new Date(now - lookback * 60000).toISOString(),
        ...(!privateEnabled ? { groupsOnly: true } : {}),
      },
      {
        signal,
        onProgress: (value) =>
          input.progress?.({
            stage: "directory",
            processed: value.processed,
            total: value.total,
            pages: value.pages,
          }),
      },
    );
  }
  return discovered;
}
