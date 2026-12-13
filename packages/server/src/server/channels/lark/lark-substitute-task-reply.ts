import type { LarkSubstituteTask } from "@getpaseo/protocol/messages";
import { formatLarkSubstituteReply } from "./lark-message-format.js";

/** Final delivery uses the task snapshot, including answers completed after review. */
export function formatLarkSubstituteTaskReply(text: string, task: LarkSubstituteTask): string {
  const disclosure = task.configurationSnapshot?.disclosure;
  if (!disclosure) return text;
  return formatLarkSubstituteReply(text, {
    source: "configured_target",
    configuredTarget: { openId: "", name: null },
    observedMention: {
      key: null,
      name: null,
      openId: null,
      userId: null,
      appId: null,
      idType: null,
    },
    disclosure,
  });
}
