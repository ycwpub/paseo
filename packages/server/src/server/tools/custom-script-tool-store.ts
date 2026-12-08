import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { CustomCliToolsConfigSchema } from "@getpaseo/protocol/tools/cli-tool-catalog";
import {
  ScriptCliToolDefinitionSchema,
  type ScriptCliToolDefinition,
} from "@getpaseo/protocol/tools/custom-script-tools";
import { runScriptTool, validateScriptTool } from "./custom-script-tool-runner.js";

interface InspectedScriptTool {
  tool: ScriptCliToolDefinition | null;
  version: string | null;
  error: string | null;
}

const writes = new Map<string, Promise<unknown>>();

function versionOf(tool: ScriptCliToolDefinition): string {
  return createHash("sha256").update(JSON.stringify(tool)).digest("hex");
}

async function readConfig(home: string) {
  const path = resolve(home, "tools.json");
  let raw: string | null = null;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const source = raw === null ? { tools: [] } : JSON.parse(raw);
  const parsed = CustomCliToolsConfigSchema.parse(source);
  return { path, raw, source: source as { tools: Record<string, unknown>[] }, parsed };
}

async function writeConfig(config: Awaited<ReturnType<typeof readConfig>>) {
  CustomCliToolsConfigSchema.parse(config.source);
  await mkdir(resolve(config.path, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${config.path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(config.source, null, 2)}\n`, { mode: 0o600 });
    let current: string | null = null;
    try {
      current = await readFile(config.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (current !== config.raw) throw new Error("工具配置已发生变更，请刷新后重试。");
    await rename(temporary, config.path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function serializeWrite<T>(home: string, action: () => Promise<T>): Promise<T> {
  const key = resolve(home);
  const previous = writes.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(action);
  writes.set(key, current);
  void current
    .finally(() => {
      if (writes.get(key) === current) writes.delete(key);
    })
    .catch(() => undefined);
  return current;
}

function failed(error: unknown): InspectedScriptTool {
  return {
    tool: null,
    version: null,
    error: error instanceof Error ? error.message : String(error),
  };
}

export async function inspectScriptTool(home: string, id: string): Promise<InspectedScriptTool> {
  try {
    const config = await readConfig(home);
    const tool = config.parsed.tools.find((entry) => entry.id === id);
    if (!tool) return { tool: null, version: null, error: null };
    if (!tool.type) throw new Error("旧命令注册工具不能通过脚本编辑器修改。");
    return { tool, version: versionOf(tool), error: null };
  } catch (error) {
    return failed(error);
  }
}

export function saveScriptTool(
  home: string,
  definition: ScriptCliToolDefinition,
  expectedVersion: string | null,
): Promise<InspectedScriptTool> {
  return serializeWrite(home, async () => {
    try {
      const tool = ScriptCliToolDefinitionSchema.parse(definition);
      validateScriptTool(tool);
      const config = await readConfig(home);
      const existing = config.parsed.tools.find((entry) => entry.id === tool.id);
      if (existing && !existing.type) throw new Error("工具名已被旧命令注册占用。");
      const version = existing?.type ? versionOf(existing) : null;
      if (version !== expectedVersion) throw new Error("工具编辑冲突，请刷新后重试。");
      const savedTool = {
        ...tool,
        ...(existing?.type && tool.usage === undefined && existing.usage !== undefined
          ? { usage: existing.usage }
          : {}),
        ...(existing?.type && tool.requirements === undefined && existing.requirements !== undefined
          ? { requirements: existing.requirements }
          : {}),
      };
      const index = config.source.tools.findIndex((entry) => entry.id === tool.id);
      if (index < 0) config.source.tools.push(savedTool);
      else config.source.tools[index] = savedTool;
      await writeConfig(config);
      return { tool: savedTool, version: versionOf(savedTool), error: null };
    } catch (error) {
      return failed(error);
    }
  });
}

export function deleteScriptTool(home: string, id: string, expectedVersion: string) {
  return serializeWrite(home, async () => {
    try {
      const config = await readConfig(home);
      const tool = config.parsed.tools.find((entry) => entry.id === id);
      if (!tool?.type) throw new Error("未找到自定义脚本工具。");
      if (versionOf(tool) !== expectedVersion) throw new Error("工具删除冲突，请刷新后重试。");
      config.source.tools = config.source.tools.filter((entry) => entry.id !== id);
      await writeConfig(config);
      return { id, error: null };
    } catch (error) {
      return { id, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export async function runSavedScriptTool(
  home: string,
  id: string,
  input: Record<string, unknown>,
  cwd?: string,
) {
  const inspected = await inspectScriptTool(home, id);
  if (inspected.error || !inspected.tool || (cwd !== undefined && !isAbsolute(cwd))) {
    return {
      stdout: "",
      stderr: "",
      exitCode: 2,
      error:
        inspected.error ?? (!inspected.tool ? `未知脚本工具：${id}` : "工作目录必须是绝对路径。"),
    };
  }
  return runScriptTool(inspected.tool, input, { cwd: cwd ?? resolve(home) });
}
