import { normalizeLarkApiMessage } from "./lark-message-format.js";
import { toLarkDirectoryMessageTime } from "./lark-directory-message.js";

export interface LarkGroupDirectoryCandidate {
  openId: string;
  displayName: string | null;
  latestMessageContent: string;
  latestMessageAt: string;
  messageCount: number;
}

export function collectLarkGroupDirectoryUsers(input: {
  appId: string;
  rawMessages: readonly unknown[];
}): {
  candidates: LarkGroupDirectoryCandidate[];
  scannedMessageCount: number;
} {
  void input.appId;
  const identities = new Map<string, LarkGroupDirectoryCandidate & { createTime: number }>();
  let scannedMessageCount = 0;

  for (const rawMessage of input.rawMessages) {
    const event = normalizeLarkApiMessage(rawMessage, "");
    if (!event) continue;
    scannedMessageCount += 1;
    if (
      event.senderType !== "user" ||
      !event.openId ||
      !/^ou_[A-Za-z0-9_-]+$/u.test(event.openId)
    ) {
      continue;
    }
    const createTime = event.createTime ?? 0;
    const existing = identities.get(event.openId);
    const displayName = event.displayName?.trim() || null;
    const latestMessageContent = event.text.trim() || "（无文本内容）";
    const latestMessageAt = toLarkDirectoryMessageTime(event.createTime, new Date(0).toISOString());
    if (!existing) {
      identities.set(event.openId, {
        openId: event.openId,
        displayName,
        createTime,
        latestMessageContent,
        latestMessageAt,
        messageCount: 1,
      });
      continue;
    }
    if (createTime >= existing.createTime) {
      identities.set(event.openId, {
        openId: event.openId,
        displayName: displayName ?? existing.displayName,
        createTime,
        latestMessageContent,
        latestMessageAt,
        messageCount: existing.messageCount + 1,
      });
    } else {
      existing.messageCount += 1;
    }
  }

  return {
    scannedMessageCount,
    candidates: [...identities.values()]
      .sort((left, right) => right.createTime - left.createTime)
      .map(({ createTime: _createTime, ...candidate }) => candidate),
  };
}
