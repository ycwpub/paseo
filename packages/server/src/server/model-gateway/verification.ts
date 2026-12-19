import type { ArkConnection, ArkModelMetadata } from "@getpaseo/protocol/ark-models";
import {
  isLegacyArkV3BaseUrl,
  resolveArkWireBaseUrl,
  wireApiRoute,
} from "@getpaseo/protocol/ark-endpoint";
import { resolveModelTransport, AGENT_WIRE_API } from "./transport.js";
import { verifyImageCapability } from "./image-capability.js";

function sendModelRequest(
  baseUrl: string,
  token: string,
  wire: ArkConnection["wire_api"],
  body: Record<string, unknown>,
  timeout = 45000,
) {
  return fetch(baseUrl.replace(/\/+$/, "") + "/" + wireApiRoute(wire), {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
      ...(wire === "messages" ? { "x-api-key": token, "anthropic-version": "2023-06-01" } : {}),
    },
  });
}

export interface ArkModelIdentityProbe {
  url: string;
  endpoint: string;
  wire: ArkConnection["wire_api"];
  headers: Record<string, string>;
  timeoutMs?: number;
  secret?: string;
}

/** Read the upstream model identity returned by an Ark endpoint probe. */
export async function probeArkModelIdentity(input: ArkModelIdentityProbe): Promise<string> {
  const prompt = "Reply exactly PASEO_MODEL_CONNECTION_OK. This is a connection test.";
  const body =
    input.wire === "responses"
      ? { model: input.endpoint, input: prompt, max_output_tokens: 64 }
      : { model: input.endpoint, messages: [{ role: "user", content: prompt }], max_tokens: 64 };
  const response = await fetch(input.url, {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(input.timeoutMs ?? 45000),
    redirect: "error",
    headers: {
      "content-type": "application/json",
      ...(input.wire === "messages" ? { "anthropic-version": "2023-06-01" } : {}),
      ...input.headers,
    },
  });
  const value = (await response.json()) as { model?: unknown };
  // Never echo response/error payloads or credential-bearing URLs.
  if (!response.ok) throw new Error(`模型连接测试失败 (HTTP ${response.status})`);
  if (!JSON.stringify(value).includes("PASEO_MODEL_CONNECTION_OK"))
    throw new Error("模型没有返回预期测试结果");
  if (
    typeof value.model !== "string" ||
    (input.secret !== undefined && value.model.includes(input.secret)) ||
    value.model.length > 256
  )
    throw new Error("模型返回的身份无效");
  return value.model;
}

async function verifyIdentity(
  baseUrl: string,
  token: string,
  endpoint: string,
  wire: ArkConnection["wire_api"],
) {
  return probeArkModelIdentity({
    url: baseUrl.replace(/\/+$/, "") + "/" + wireApiRoute(wire),
    endpoint,
    wire,
    headers: {
      authorization: "Bearer " + token,
      ...(wire === "messages" ? { "x-api-key": token } : {}),
    },
    secret: token,
  });
}

export async function verifyModelConnection(
  connection: ArkConnection,
  apiKey: string,
): Promise<ArkModelMetadata> {
  if (
    connection.proxy?.mode !== "external" &&
    connection.wire_api === "messages" &&
    isLegacyArkV3BaseUrl(connection.base_url)
  )
    throw new Error(
      "协议不匹配：方舟 Messages 协议请将 Base URL 改为公共前缀 https://ark-cn-beijing.bytedance.net/api，或配置本机/外部模型代理。",
    );
  const upstreamBaseUrl = resolveArkWireBaseUrl(connection.base_url, connection.wire_api);
  let baseUrl = upstreamBaseUrl,
    token = apiKey,
    endpoint = connection.endpoint;
  let wire = connection.wire_api;
  if (connection.proxy && connection.proxy.mode !== "direct") {
    const agent = connection.agents[0] ?? "codex";
    const transport = await resolveModelTransport(connection, agent);
    ({ baseUrl, token, endpoint } = transport);
    wire = AGENT_WIRE_API[agent];
  }
  let model = await verifyIdentity(baseUrl, token, endpoint, wire);
  // LiteLLM returns our routing alias as model. Keep the Agent transport test above,
  // but read model identity from the upstream API using its original wire protocol.
  if (connection.proxy?.mode === "local")
    model = await verifyIdentity(upstreamBaseUrl, apiKey, connection.endpoint, connection.wire_api);
  const supportsImage = await verifyImageCapability(endpoint, wire, (body) =>
    sendModelRequest(baseUrl, token, wire, body, 20000),
  );
  const modalities = new Set<NonNullable<ArkModelMetadata["inputModalities"]>[number]>([
    "text",
    ...(connection.metadata?.inputModalities ?? []),
  ]);
  if (supportsImage) modalities.add("image");
  return { model, source: "response", inputModalities: [...modalities] };
}
