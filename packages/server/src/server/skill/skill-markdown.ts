import type { Skill } from "@getpaseo/protocol/messages";

export interface ParsedSkillMarkdown {
  name?: string;
  description?: string;
  body: string;
}

function yamlQuoted(value: string): string {
  return JSON.stringify(value);
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function stripSkillFrontMatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/u, "");
  if (!normalized.startsWith("---")) {
    return normalized.trim();
  }
  const match = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/u.exec(normalized);
  if (!match) {
    return normalized.trim();
  }
  return normalized.slice(match[0].length).trim();
}

export function parseSkillMarkdown(content: string): ParsedSkillMarkdown {
  const normalized = content.replace(/^\uFEFF/u, "");
  const body = stripSkillFrontMatter(normalized);
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/u.exec(normalized);
  if (!match) return { body };
  const fields: Record<string, string> = {};
  for (const rawLine of match[1]!.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = stripOuterQuotes(line.slice(separator + 1).trim());
    if (value) fields[key] = value;
  }
  return {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.description ? { description: fields.description } : {}),
    body,
  };
}

export function formatSkillMarkdown(skill: Skill): string {
  const body = stripSkillFrontMatter(skill.content ?? "");
  const description = skill.description?.trim() || "Paseo-managed skill";
  return [
    "---",
    `name: ${yamlQuoted(skill.name.trim())}`,
    `description: ${yamlQuoted(description)}`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}
