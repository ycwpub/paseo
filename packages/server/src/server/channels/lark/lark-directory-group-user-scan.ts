import { normalizeLarkApiMessage } from "./lark-message-format.js";

export interface LarkGroupDirectoryIdentity {
  openId: string;
  displayName: string | null;
}

export function collectLarkGroupDirectoryUsers(input: {
  appId: string;
  rawMessages: readonly unknown[];
}): {
  identities: LarkGroupDirectoryIdentity[];
  scannedMessageCount: number;
} {
  void input.appId;
  const identities = new Map<string, LarkGroupDirectoryIdentity & { createTime: number }>();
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
    if (!existing) {
      identities.set(event.openId, {
        openId: event.openId,
        displayName,
        createTime,
      });
      continue;
    }
    if (displayName && createTime >= existing.createTime) {
      identities.set(event.openId, {
        openId: event.openId,
        displayName,
        createTime,
      });
    }
  }

  return {
    scannedMessageCount,
    identities: [...identities.values()].map(({ openId, displayName }) => ({
      openId,
      displayName,
    })),
  };
}
