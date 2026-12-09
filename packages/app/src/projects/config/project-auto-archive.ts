import type { PaseoConfigRaw } from "@getpaseo/protocol/messages";

export interface AutoArchiveDraft {
  enabled: boolean;
  days: string;
  action?: "archive" | "delete";
}

export function autoArchiveFieldsSupported(value: AutoArchiveDraft, supported: boolean): boolean {
  return supported || value.action === "delete";
}

export function channelAutoArchiveDraftToForm(value: AutoArchiveDraft) {
  return {
    autoArchiveAgent: value.enabled && value.action !== "delete",
    autoDeleteAgent: value.enabled && value.action === "delete",
    autoArchiveDays: value.days,
  };
}

export function projectAutoArchiveToDraft(config: PaseoConfigRaw): AutoArchiveDraft {
  const archive = config.project?.autoArchive;
  return {
    enabled: archive?.enabled ?? false,
    days: String(archive?.days ?? 1),
    ...(archive?.action ? { action: archive.action } : {}),
  };
}

export function parseAutoArchiveDays(value: string): number {
  const trimmed = value.trim();
  const days = Number(trimmed);
  if (!/^[0-9]+$/.test(trimmed) || !Number.isSafeInteger(days) || days < 0) {
    throw new Error("归档 / 删除时间必须是非负整数");
  }
  return days;
}

export function autoArchiveDraftError(
  value: AutoArchiveDraft,
  deleteSupported = true,
): string | null {
  if (value.action === "delete" && !deleteSupported) {
    return "更新宿主后可使用自动删除；当前草稿已保留，请升级或选择自动归档。";
  }
  try {
    parseAutoArchiveDays(value.days);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function channelAutoArchiveInput(
  form: { autoArchiveAgent: boolean; autoDeleteAgent?: boolean; autoArchiveDays: string },
  includeDays: boolean,
): { autoArchiveAgent: boolean; autoDeleteAgent: boolean; autoArchiveDays?: number } {
  if (form.autoArchiveAgent && form.autoDeleteAgent) {
    throw new Error("自动归档与自动删除互斥");
  }
  return {
    autoArchiveAgent: form.autoArchiveAgent,
    autoDeleteAgent: form.autoDeleteAgent === true,
    ...(includeDays ? { autoArchiveDays: parseAutoArchiveDays(form.autoArchiveDays) } : {}),
  };
}
