import type { ArkConnection, ArkModelMetadata } from "@getpaseo/protocol/ark-models";
import { resolveModelTransport, AGENT_WIRE_API } from "./transport.js";
import { verifyImageCapability } from "./image-capability.js";

function sendModelRequest(
  baseUrl: string,
  token: string,
  wire: ArkConnection["wire_api"],
  body: Record<string, unknown>,
  timeout = 45000,
) {
  const route = wire === "chat_completions" ? "chat/completions" : wire;
  return fetch(baseUrl.replace(/\/+$/, "") + "/" + route, {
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

async function verifyIdentity(
  baseUrl: string,
  token: string,
  endpoint: string,
  wire: ArkConnection["wire_api"],
) {
  const prompt = "Reply exactly PASEO_MODEL_CONNECTION_OK. This is a connection test.";
  const body =
    wire === "responses"
      ? { model: endpoint, input: prompt, max_output_tokens: 64 }
      : { model: endpoint, messages: [{ role: "user", content: prompt }], max_tokens: 64 };
  const response = await sendModelRequest(baseUrl, token, wire, body);
  const value = (await response.json()) as { model?: unknown };
  // Never echo response/error payloads or credential-bearing URLs.
  if (!response.ok) throw new Error(`模型连接测试失败 (HTTP ${response.status})`);
  if (!JSON.stringify(value).includes("PASEO_MODEL_CONNECTION_OK"))
    throw new Error("模型没有返回预期测试结果");
  if (typeof value.model !== "string" || value.model.includes(token) || value.model.length > 256)
    throw new Error("模型返回的身份无效");
  return value.model;
}

export async function verifyModelConnection(
  connection: ArkConnection,
  apiKey: string,
): Promise<ArkModelMetadata> {
  let baseUrl = connection.base_url,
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
    model = await verifyIdentity(
      connection.base_url,
      apiKey,
      connection.endpoint,
      connection.wire_api,
    );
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
