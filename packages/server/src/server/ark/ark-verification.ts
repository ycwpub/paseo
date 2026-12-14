import type { ArkConnection, ArkModelMetadata } from "@getpaseo/protocol/ark-models";
import { startArkProxy } from "./ark-proxy.js";
import { object, list, text } from "./ark-wire.js";

export async function verifyArkUpstream(
  connection: ArkConnection,
  apiKey: string,
): Promise<ArkModelMetadata> {
  const proxy = await startArkProxy({
    baseUrl: connection.base_url,
    wireApi: connection.wire_api,
    endpoint: connection.endpoint,
    apiKey,
  });
  const request = async (body: Record<string, unknown>) => {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${proxy.token}`, "content-type": "application/json" },
      body: JSON.stringify({ model: connection.endpoint, max_output_tokens: 2048, ...body }),
      signal: AbortSignal.timeout(45000),
    });
    const payload = object(await response.json());
    if (!response.ok)
      throw new Error(
        text(object(payload.error).message) || `Ark request failed (${response.status})`,
      );
    return payload;
  };
  try {
    const input = [
      { role: "user", content: "Call paseo_ark_probe with value 'ok'. This is a connection test." },
    ];
    const tools = [
      {
        type: "function",
        name: "paseo_ark_probe",
        description: "Returns the connection test marker",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
    ];
    const first = await request({
      input,
      tools,
      tool_choice: { type: "function", name: "paseo_ark_probe" },
    });
    const call = list(first.output)
      .map(object)
      .find((item) => item.type === "function_call" && item.name === "paseo_ark_probe");
    if (!call || !text(call.call_id) || !text(call.arguments))
      throw new Error("Ark endpoint did not return the required tool call");
    const argumentsValue = object(JSON.parse(text(call.arguments)));
    if (argumentsValue.value !== "ok")
      throw new Error("Ark endpoint returned an invalid test tool argument");
    const second = await request({
      input: [
        ...input,
        call,
        { type: "function_call_output", call_id: call.call_id, output: "PASEO_ARK_TOOL_OK" },
        { role: "user", content: "Reply with the tool result marker exactly." },
      ],
      tools,
      tool_choice: "none",
    });
    const output = list(second.output)
      .map(object)
      .filter((item) => item.type === "message")
      .flatMap((item) => list(item.content).map(object))
      .map((item) => text(item.text))
      .join("");
    if (!output.includes("PASEO_ARK_TOOL_OK"))
      throw new Error("Ark endpoint did not consume the test tool result");
    const model = text(first.model) || text(second.model);
    if (!model || model.includes(apiKey) || model.length > 256)
      throw new Error("Ark endpoint returned an invalid model identity");
    return { model, source: "response", inputModalities: ["text"] };
  } finally {
    await proxy.close();
  }
}
