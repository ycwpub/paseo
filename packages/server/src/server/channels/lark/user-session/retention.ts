import type { StoredAgentRecord } from "../../../agent/agent-storage.js";
import type { EffectiveArchivePolicy } from "../../../project/project-auto-archive-service.js";
import type { LarkUserStore } from "./store.js";
import { resolveLarkTargetProjectId } from "../lark-project-target.js";

export function personalRetention(
  store: LarkUserStore,
  record: StoredAgentRecord,
  projectId: string,
  home: string,
): EffectiveArchivePolicy | null {
  const modeId = record.labels["lark.userModeId"];
  if (!modeId) return null;
  const mode = store.mode(modeId);
  if (
    !mode ||
    resolveLarkTargetProjectId(mode.target, home) !== projectId ||
    (!mode.autoArchiveAgent && !mode.autoDeleteAgent)
  )
    return null;
  return {
    enabled: true,
    days: mode.autoArchiveDays ?? 1,
    action: mode.autoDeleteAgent ? "delete" : "archive",
    source: `lark:user:${modeId}`,
  };
}
