import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  buildCliToolCatalog,
  CustomCliToolsConfigSchema,
  type CustomCliToolDefinition,
} from "@getpaseo/protocol/tools/cli-tool-catalog";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";

export async function readCliToolCatalog(paseoHome: string) {
  const configPath = resolve(paseoHome, "tools.json");
  let customTools: CustomCliToolDefinition[] = [];
  let configError: string | null = null;
  try {
    customTools = CustomCliToolsConfigSchema.parse(
      JSON.parse(await readFile(configPath, "utf8")),
    ).tools;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      configError = `无法读取自定义工具配置：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { tools: buildCliToolCatalog(customTools), customTools, configPath, configError };
}

export async function listCliTools(paseoHome: string, requestId: string) {
  const { customTools: _customTools, ...catalog } = await readCliToolCatalog(paseoHome);
  return { requestId, ...catalog, error: null };
}

export function dispatchCliToolCatalogMessage(
  message: SessionInboundMessage,
  paseoHome: string,
  emit: (message: SessionOutboundMessage) => void,
): Promise<void> | undefined {
  if (message.type !== "cli_tools.list.request") return undefined;
  return listCliTools(paseoHome, message.requestId).then((payload) => {
    emit({ type: "cli_tools.list.response", payload });
    return;
  });
}
