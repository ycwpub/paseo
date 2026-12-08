import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  buildCliToolCatalog,
  CustomCliToolsConfigSchema,
  type CustomCliToolDefinition,
} from "@getpaseo/protocol/tools/cli-tool-catalog";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  inspectScriptTool,
  saveScriptTool,
  deleteScriptTool,
  runSavedScriptTool,
} from "./custom-script-tool-store.js";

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
  switch (message.type) {
    case "cli_tools.list.request":
      return listCliTools(paseoHome, message.requestId).then((payload) => {
        emit({ type: "cli_tools.list.response", payload });
        return;
      });
    case "cli_tools.inspect.request":
      return inspectScriptTool(paseoHome, message.id).then((result) => {
        emit({
          type: "cli_tools.inspect.response",
          payload: { requestId: message.requestId, ...result },
        });
        return;
      });
    case "cli_tools.save.request":
      return saveScriptTool(paseoHome, message.tool, message.expectedVersion).then((result) => {
        emit({
          type: "cli_tools.save.response",
          payload: { requestId: message.requestId, ...result },
        });
        return;
      });
    case "cli_tools.delete.request":
      return deleteScriptTool(paseoHome, message.id, message.expectedVersion).then((result) => {
        emit({
          type: "cli_tools.delete.response",
          payload: { requestId: message.requestId, ...result },
        });
        return;
      });
    case "cli_tools.run.request":
      return runSavedScriptTool(paseoHome, message.id, message.input, message.cwd).then(
        (result) => {
          emit({
            type: "cli_tools.run.response",
            payload: { requestId: message.requestId, ...result },
          });
          return;
        },
      );
    default:
      return undefined;
  }
}
