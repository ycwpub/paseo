import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { isLegacyArkV3BaseUrl, resolveArkNativeBaseUrl } from "@getpaseo/protocol/ark-endpoint";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveArkCredential } from "../ark/ark-credentials.js";
import { gatewayAlias, gatewayDirectory } from "./paths.js";

export const AGENT_WIRE_API = {
  codex: "responses",
  traecli: "responses",
  claude: "messages",
  opencode: "chat_completions",
} as const;
export function connectionRoute(connection: ArkConnection, agent: ArkAgent) {
  const mode = connection.proxy?.mode ?? "direct";
  if (mode === "direct" && connection.wire_api !== AGENT_WIRE_API[agent])
    throw new Error(
      `协议不匹配：${agent} 使用 ${AGENT_WIRE_API[agent]}，请配置本机或外部模型代理。`,
    );
  if (
    mode !== "external" &&
    connection.wire_api === "messages" &&
    isLegacyArkV3BaseUrl(connection.base_url)
  )
    throw new Error(
      "协议不匹配：方舟 Messages 协议请将 Base URL 改为公共前缀 https://ark-cn-beijing.bytedance.net/api，或配置本机/外部模型代理。",
    );
  if (mode === "external" && (!connection.proxy?.base_url || !connection.proxy.api_key))
    throw new Error("外部代理需要地址及代理 API Key 环境变量名。");
  return mode;
}
export async function resolveModelTransport(
  connection: ArkConnection,
  agent: ArkAgent,
  options: { directory?: string; credential?: typeof resolveArkCredential } = {},
) {
  const mode = connectionRoute(connection, agent);
  const resolve = options.credential ?? resolveArkCredential;
  if (mode === "local") {
    const directory = options.directory ?? gatewayDirectory();
    const manifest = JSON.parse(await readFile(path.join(directory, "active.json"), "utf8")) as {
      port: number;
      providerIds: string[];
      aliases?: string[];
    };
    const alias = gatewayAlias(connection.id, connection.endpoint);
    if (
      !(manifest.aliases
        ? manifest.aliases.includes(alias)
        : manifest.providerIds.includes(connection.id))
    )
      throw new Error("此模型尚未接入本机模型代理，请在模型的 Agent 配置中测试或保存。");
    const secrets = JSON.parse(
      await readFile(path.join(directory, "credentials.json"), "utf8"),
    ) as {
      gatewayToken: string;
    };
    return {
      baseUrl: `http://127.0.0.1:${manifest.port}/v1`,
      token: secrets.gatewayToken,
      endpoint: alias,
    };
  }
  const name = mode === "external" ? connection.proxy!.api_key! : connection.api_key;
  const credential = await resolve(name);
  if (!credential.value) throw new Error(`API Key 环境变量 ${name}: ${credential.status}`);
  return {
    baseUrl:
      mode === "external"
        ? connection.proxy!.base_url!
        : resolveArkNativeBaseUrl(connection.base_url, agent),
    token: credential.value,
    endpoint:
      mode === "external"
        ? (connection.proxy?.models?.[connection.endpoint] ?? connection.endpoint)
        : connection.endpoint,
  };
}
