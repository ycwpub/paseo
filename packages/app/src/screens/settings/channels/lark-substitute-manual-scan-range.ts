import {
  getLarkSubstituteGroupScan,
  type LarkSubstituteMode,
  type LarkSubstituteTaskScanRange,
} from "@getpaseo/protocol/messages";

const MAX_SCAN_LOOKBACK_MINUTES = 10_080;

export interface LarkSubstituteManualScanRangeFields {
  lookbackMinutes: string;
  excludeRecentMinutes: string;
}
export interface LarkSubstituteManualScanTargetFields {
  groupChatIds: string;
  privateChatIds: string;
}

export type LarkSubstituteManualScanRangeResult =
  | { ok: true; value: LarkSubstituteTaskScanRange }
  | { ok: false; error: string };

export function getLarkSubstituteManualScanRangeDefaults(
  mode: LarkSubstituteMode,
): LarkSubstituteManualScanRangeFields {
  const configuredScan = mode.privateScan.enabled
    ? mode.privateScan
    : getLarkSubstituteGroupScan(mode);
  return {
    lookbackMinutes: String(configuredScan.lookbackMinutes),
    excludeRecentMinutes: String(configuredScan.excludeRecentMinutes),
  };
}

export function parseLarkSubstituteManualScanRange(
  fields: LarkSubstituteManualScanRangeFields,
  targetFields?: LarkSubstituteManualScanTargetFields,
): LarkSubstituteManualScanRangeResult {
  const lookbackMinutes = Number(fields.lookbackMinutes.trim());
  const excludeRecentMinutes = Number(fields.excludeRecentMinutes.trim());
  if (
    !Number.isInteger(lookbackMinutes) ||
    lookbackMinutes < 1 ||
    lookbackMinutes > MAX_SCAN_LOOKBACK_MINUTES
  ) {
    return { ok: false, error: "扫描范围必须是 1 到 10080 之间的整数分钟。" };
  }
  if (
    !Number.isInteger(excludeRecentMinutes) ||
    excludeRecentMinutes < 0 ||
    excludeRecentMinutes >= lookbackMinutes
  ) {
    return {
      ok: false,
      error: "排除最近必须是非负整数，并且小于扫描范围。",
    };
  }
  const targets: NonNullable<LarkSubstituteTaskScanRange["targets"]> = [];
  for (const kind of ["group", "private"] as const) {
    const text =
      (kind === "group" ? targetFields?.groupChatIds : targetFields?.privateChatIds) ?? "";
    for (const chatId of new Set(text.split(/[\s,，;；]+/u).filter(Boolean))) {
      if (!/^\d{1,80}$/u.test(chatId))
        return {
          ok: false,
          error: "指定会话必须填写数字会话 ID，多个 ID 用逗号、空格或换行分隔。",
        };
      if (targets.some((target) => target.chatId === chatId))
        return { ok: false, error: "同一会话不能同时指定为群聊和私聊。" };
      targets.push({ chatId, kind });
    }
  }
  if (targets.length > 100) return { ok: false, error: "本次最多指定 100 个会话。" };
  return {
    ok: true,
    value: {
      lookbackMinutes,
      excludeRecentMinutes,
      ...(targets.length ? { targets } : {}),
    },
  };
}
