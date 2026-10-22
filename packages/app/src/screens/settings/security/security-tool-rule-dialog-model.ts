import { extractToolCommandHierarchy } from "@getpaseo/protocol/messages";

export interface ToolCommandPreset {
  label: "程序级" | "子命令级" | "完整指令";
  value: string;
}

export function buildToolCommandPresets(command: string): ToolCommandPreset[] {
  const trimmed = command.trim();
  const hierarchy = extractToolCommandHierarchy(trimmed);
  if (hierarchy.length === 0) return [];
  const presets: ToolCommandPreset[] = hierarchy.map((value, index) => ({
    label: index === 0 ? "程序级" : "子命令级",
    value,
  }));
  if (trimmed && presets.at(-1)?.value !== trimmed) {
    presets.push({ label: "完整指令", value: trimmed });
  }
  return presets;
}
