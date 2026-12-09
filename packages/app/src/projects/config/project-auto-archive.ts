import type { PaseoConfigRaw } from "@getpaseo/protocol/messages";

export interface AutoArchiveDraft {
  enabled: boolean;
  days: string;
}

export function projectAutoArchiveToDraft(config: PaseoConfigRaw): AutoArchiveDraft {
  const archive = config.project?.autoArchive;
  return { enabled: archive?.enabled ?? false, days: String(archive?.days ?? 1) };
}

export function parseAutoArchiveDays(value: string): number {
  const trimmed = value.trim();
  const days = Number(trimmed);
  if (!/^[0-9]+$/.test(trimmed) || !Number.isSafeInteger(days) || days < 0) {
    throw new Error("归档天数必须是非负整数");
  }
  return days;
}

export function autoArchiveDraftError(value: AutoArchiveDraft): string | null {
  try {
    parseAutoArchiveDays(value.days);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function channelAutoArchiveInput(
  form: { autoArchiveAgent: boolean; autoArchiveDays: string },
  includeDays: boolean,
): { autoArchiveAgent: boolean; autoArchiveDays?: number } {
  return {
    autoArchiveAgent: form.autoArchiveAgent,
    ...(includeDays ? { autoArchiveDays: parseAutoArchiveDays(form.autoArchiveDays) } : {}),
  };
}
