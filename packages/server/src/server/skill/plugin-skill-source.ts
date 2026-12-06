import { cp, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Skill } from "@getpaseo/protocol/messages";
import { ensurePrivateDirectoryAsync, pathExists } from "../plugin/async-io.js";

export async function copyPluginSkillSource(skill: Skill, destination: string): Promise<boolean> {
  if (!skill.pluginId || !skill.path || !(await pathExists(skill.path))) return false;
  if (!(await stat(skill.path)).isFile() || path.basename(skill.path) !== "SKILL.md") return false;
  const sourceDirectory = path.dirname(skill.path);
  await rm(destination, { recursive: true, force: true });
  await ensurePrivateDirectoryAsync(path.dirname(destination));
  await cp(sourceDirectory, destination, { recursive: true });
  return true;
}
