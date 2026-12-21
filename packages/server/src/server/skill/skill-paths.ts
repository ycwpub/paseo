import path from "node:path";

export type SkillAgentProvider = "agents" | "codex" | "claude" | "trae";

export interface SkillAgentDir {
  provider: SkillAgentProvider;
  dir: string;
}

export function canonicalSkillName(name: string): string {
  return name.trim().toLowerCase();
}

export function isValidSkillName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && !/[\s/]/u.test(trimmed);
}

export function sanitizeSkillDirName(name: string): string {
  const sanitized = name
    .trim()
    .replace(/[^\w.-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  return sanitized || "skill";
}

/** Paseo's own canonical skill directory, mirrored from agents and published back to them. */
export function paseoSkillsRoot(paseoHome: string): string {
  return path.join(paseoHome, "skills");
}

/** Legacy materialization root; only read for cleanup and import exclusion. */
export function legacySkillsMaterializedRoot(paseoHome: string): string {
  return path.join(paseoHome, "skills-materialized");
}
