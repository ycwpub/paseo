import type { ArkConnection, ArkModelMetadata } from "@getpaseo/protocol/ark-models";
import { resolveModelTransport, AGENT_WIRE_API } from "./transport.js";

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
  const prompt = "Reply exactly PASEO_MODEL_CONNECTION_OK. This is a connection test.";
  let body: Record<string, unknown> = { model: endpoint };
  if (wire === "responses") body = { ...body, input: prompt, max_output_tokens: 64 };
  else body = { ...body, messages: [{ role: "user", content: prompt }], max_tokens: 64 };
  const route = wire === "chat_completions" ? "chat/completions" : wire;
  const response = await fetch(baseUrl.replace(/\/+$/, "") + "/" + route, {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
      ...(wire === "messages" ? { "x-api-key": token, "anthropic-version": "2023-06-01" } : {}),
    },
  });
  const value = (await response.json()) as { model?: unknown };
  // Never echo response/error payloads or credential-bearing URLs.
  if (!response.ok) throw new Error(`模型连接测试失败 (HTTP ${response.status})`);
  if (!JSON.stringify(value).includes("PASEO_MODEL_CONNECTION_OK"))
    throw new Error("模型没有返回预期测试结果");
  if (typeof value.model !== "string" || value.model.includes(token) || value.model.length > 256)
    throw new Error("模型返回的身份无效");
  // LiteLLM returns our routing alias as model. Keep the Agent transport test above,
  // but read model identity from the upstream API using its original wire protocol.
  if (connection.proxy?.mode === "local")
    return verifyModelConnection({ ...connection, proxy: undefined }, apiKey);
  return { model: value.model, source: "response", inputModalities: ["text"] };
}
