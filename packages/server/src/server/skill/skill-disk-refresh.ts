import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Skill } from "@getpaseo/protocol/messages";
import { parseSkillMarkdown, stripSkillFrontMatter } from "./skill-markdown.js";
import {
  canonicalSkillName,
  isValidSkillName,
  paseoSkillsRoot,
  sanitizeSkillDirName,
} from "./skill-paths.js";

export interface SkillDiskReconcileOptions {
  paseoHome: string;
  skills: readonly Skill[];
  /** Last write time of skills.json; only newer materialized files are imported. */
  storeMtimeMs: number;
  now?: () => number;
}

export interface SkillDiskReconcileResult {
  skills: Skill[];
  updatedSkillIds: string[];
}

async function readNewerSkillFile(
  skillPath: string,
  storeMtimeMs: number,
): Promise<{ content: string; mtimeMs: number } | null> {
  try {
    const fileStat = await stat(skillPath);
    if (!fileStat.isFile() || fileStat.mtimeMs <= storeMtimeMs) return null;
    const content = await readFile(skillPath, "utf8");
    return { content, mtimeMs: fileStat.mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function importSkillFile(
  skill: Skill,
  file: { content: string; mtimeMs: number },
  now: () => number,
  seenNames: Set<string>,
): Skill | null {
  const parsed = parseSkillMarkdown(file.content);
  const nextName =
    parsed.name?.trim() && isValidSkillName(parsed.name) ? parsed.name.trim() : skill.name;
  const nextDescription = parsed.description?.trim() || skill.description;
  const bodyMatches = parsed.body.trim() === stripSkillFrontMatter(skill.content ?? "").trim();
  const metadataMatches =
    nextName === skill.name.trim() &&
    (nextDescription?.trim() ?? "") === (skill.description?.trim() ?? "");
  if (bodyMatches && metadataMatches) return null;

  const previousCanonical = canonicalSkillName(skill.name);
  const nextCanonical = canonicalSkillName(nextName);
  if (nextCanonical !== previousCanonical && seenNames.has(nextCanonical)) return null;

  if (nextCanonical !== previousCanonical) {
    seenNames.delete(previousCanonical);
    seenNames.add(nextCanonical);
  }
  return {
    ...skill,
    name: nextName,
    ...(nextDescription !== undefined ? { description: nextDescription } : {}),
    content: file.content,
    updatedAt: Math.max(now(), Math.floor(file.mtimeMs)),
  };
}

export async function reconcileSkillFilesFromDisk(
  options: SkillDiskReconcileOptions,
): Promise<SkillDiskReconcileResult> {
  const root = paseoSkillsRoot(options.paseoHome);
  const now = options.now ?? Date.now;
  const skills = [...options.skills];
  const updatedSkillIds: string[] = [];
  const seenNames = new Set(skills.map((skill) => canonicalSkillName(skill.name)));

  for (let index = 0; index < skills.length; index += 1) {
    const skill = skills[index]!;
    if (skill.pluginId || !isValidSkillName(skill.name)) continue;
    const skillPath = path.join(root, sanitizeSkillDirName(skill.name), "SKILL.md");
    const file = await readNewerSkillFile(skillPath, options.storeMtimeMs);
    if (!file) continue;
    const imported = importSkillFile(skill, file, now, seenNames);
    if (!imported) continue;
    skills[index] = imported;
    updatedSkillIds.push(skill.id);
  }

  return { skills, updatedSkillIds };
}
