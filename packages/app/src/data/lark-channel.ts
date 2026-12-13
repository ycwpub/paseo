export function larkChannelQueryKey(serverId: string | null) {
  return ["lark-channel", serverId] as const;
}

export function larkSubstituteModesQueryKey(serverId: string) {
  return ["lark-substitute-modes", serverId] as const;
}

export function larkAnswerEvaluationsQueryKey(serverId: string) {
  return ["lark-answer-evaluations", serverId] as const;
}

export function larkHandoffsQueryKey(serverId: string) {
  return ["lark-handoffs", serverId] as const;
}

export function larkLaneQueryKey(serverId: string, botId: string, chatId: string) {
  return ["lark-lane", serverId, botId, chatId] as const;
}

export function wecomChannelQueryKey(serverId: string) {
  return ["wecom-channel", serverId] as const;
}
