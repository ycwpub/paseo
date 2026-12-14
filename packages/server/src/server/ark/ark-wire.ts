import type { WireApi } from "@getpaseo/protocol/ark-models";
export type JsonObject = Record<string, unknown>;
export const object = (value: unknown): JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export interface ArkCall {
  id: string;
  name: string;
  arguments: string;
}
interface Message {
  role: string;
  content: string;
  calls?: ArkCall[];
  callId?: string;
}
interface Tool {
  name: string;
  description?: unknown;
  parameters: unknown;
}
export interface ArkReply {
  id: string;
  model: string;
  content: string;
  calls: ArkCall[];
  inputTokens: number;
  outputTokens: number;
  stop: string;
}
export function arkStopReason(reply: ArkReply, wire: WireApi): string {
  if (reply.stop === "length" || reply.stop === "max_tokens")
    return wire === "messages" ? "max_tokens" : "length";
  if (reply.calls.length) return wire === "messages" ? "tool_use" : "tool_calls";
  return wire === "messages" ? "end_turn" : "stop";
}
function content(value: unknown): string {
  if (typeof value === "string") return value;
  return list(value)
    .map((entry) => {
      const block = object(entry);
      if (["text", "input_text", "output_text"].includes(text(block.type))) return text(block.text);
      throw new Error(`Unsupported content block: ${text(block.type)}`);
    })
    .join("");
}
function calls(value: unknown): ArkCall[] {
  return list(value).map((entry) => {
    const call = object(entry);
    const fn = object(call.function);
    return { id: text(call.id), name: text(fn.name), arguments: text(fn.arguments) };
  });
}
function readAnthropicMessage(item: JsonObject): Message[] {
  const messages: Message[] = [];
  let message: Message = { role: text(item.role), content: "" };
  const flush = () => {
    if (message.content || message.calls?.length) {
      messages.push(message);
      message = { role: text(item.role), content: "" };
    }
  };
  for (const value of list(item.content)) {
    const block = object(value);
    if (block.type === "tool_use")
      (message.calls ??= []).push({
        id: text(block.id),
        name: text(block.name),
        arguments: JSON.stringify(block.input ?? {}),
      });
    else if (block.type === "tool_result") {
      flush();
      messages.push({
        role: "tool",
        callId: text(block.tool_use_id),
        content: content(block.content),
      });
    } else message.content += content([block]);
  }
  flush();
  return messages;
}
function appendResponsesCall(messages: Message[], item: JsonObject): void {
  const call = { id: text(item.call_id), name: text(item.name), arguments: text(item.arguments) };
  const previous = messages.at(-1);
  if (previous?.role === "assistant") (previous.calls ??= []).push(call);
  else messages.push({ role: "assistant", content: "", calls: [call] });
}
function readMessages(wire: WireApi, body: JsonObject): Message[] {
  const messages: Message[] = [];
  if (body.previous_response_id)
    throw new Error(
      "previous_response_id cannot be translated; send complete conversation history",
    );
  if (body.instructions) messages.push({ role: "system", content: content(body.instructions) });
  if (body.system) messages.push({ role: "system", content: content(body.system) });
  if (wire === "responses" && typeof body.input === "string")
    return [...messages, { role: "user", content: body.input }];
  for (const entry of list(wire === "responses" ? body.input : body.messages)) {
    const item = object(entry);
    if (wire === "responses" && item.type === "function_call") {
      appendResponsesCall(messages, item);
      continue;
    }
    if (wire === "responses" && item.type === "function_call_output") {
      messages.push({
        role: "tool",
        content: content(item.output),
        callId: text(item.call_id),
      });
      continue;
    }
    if (wire === "responses" && item.type && item.type !== "message")
      throw new Error(`Unsupported Responses item: ${text(item.type)}`);
    if (wire === "messages" && Array.isArray(item.content))
      messages.push(...readAnthropicMessage(item));
    else
      messages.push({
        role: text(item.role),
        content: item.content == null ? "" : content(item.content),
        ...(item.tool_calls ? { calls: calls(item.tool_calls) } : {}),
        ...(item.tool_call_id ? { callId: text(item.tool_call_id) } : {}),
      });
  }
  return messages;
}
function readTools(wire: WireApi, body: JsonObject): Tool[] {
  return list(body.tools).map((entry) => {
    const tool = object(entry);
    if (wire !== "messages" && tool.type !== "function")
      throw new Error(`Unsupported tool type: ${text(tool.type)}`);
    const fn = wire === "chat_completions" ? object(tool.function) : tool;
    return {
      name: text(fn.name),
      description: fn.description,
      parameters: (wire === "messages" ? fn.input_schema : fn.parameters) ?? {
        type: "object",
        properties: {},
      },
    };
  });
}
function toolChoice(wire: WireApi, target: WireApi, value: unknown): unknown {
  if (value === undefined) return undefined;
  if (typeof value === "string")
    return target === "messages" ? { type: value === "required" ? "any" : value } : value;
  const choice = object(value);
  if (wire === "messages" && choice.type !== "tool") {
    if (target === "messages") return choice;
    return choice.type === "any" ? "required" : choice.type;
  }
  const name = wire === "chat_completions" ? text(object(choice.function).name) : text(choice.name);
  if (target === "messages") return { type: "tool", name };
  if (target === "responses") return { type: "function", name };
  return { type: "function", function: { name } };
}
function requestOptions(
  source: WireApi,
  target: WireApi,
  body: JsonObject,
  endpoint: string,
): JsonObject {
  const result: JsonObject = { model: endpoint, stream: body.stream === true };
  for (const key of ["temperature", "top_p", "parallel_tool_calls"])
    if (body[key] !== undefined && !(target === "messages" && key === "parallel_tool_calls"))
      result[key] = body[key];
  const max = body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens;
  const maxFields = {
    responses: "max_output_tokens",
    chat_completions: "max_completion_tokens",
    messages: "max_tokens",
  };
  if (max !== undefined || target === "messages") result[maxFields[target]] = max ?? 8192;
  const choice = toolChoice(source, target, body.tool_choice);
  if (choice !== undefined) result.tool_choice = choice;
  return result;
}
export function convertArkRequest(
  source: WireApi,
  target: WireApi,
  body: JsonObject,
  endpoint: string,
): JsonObject {
  if (source === target) return { ...body, model: endpoint };
  const messages = readMessages(source, body),
    tools = readTools(source, body);
  const result = requestOptions(source, target, body, endpoint);
  if (target === "responses") {
    result.input = messages.flatMap((message) =>
      message.role === "tool"
        ? [{ type: "function_call_output", call_id: message.callId, output: message.content }]
        : ([
            ...(message.content
              ? [
                  {
                    role: message.role === "developer" ? "system" : message.role,
                    content: message.content,
                  },
                ]
              : []),
            ...(message.calls ?? []).map((call) => ({
              type: "function_call",
              call_id: call.id,
              name: call.name,
              arguments: call.arguments,
            })),
          ] as JsonObject[]),
    );
    if (tools.length) result.tools = tools.map((tool) => ({ type: "function", ...tool }));
    const effort = body.reasoning_effort;
    if (effort) result.reasoning = { effort };
  } else if (target === "chat_completions") {
    result.messages = messages.map((message) => ({
      role: message.role,
      content: message.content || null,
      ...(message.callId ? { tool_call_id: message.callId } : {}),
      ...(message.calls?.length
        ? {
            tool_calls: message.calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            })),
          }
        : {}),
    }));
    if (tools.length) result.tools = tools.map((tool) => ({ type: "function", function: tool }));
    const effort = object(body.reasoning).effort;
    if (effort) result.reasoning_effort = effort;
    if (body.stream) result.stream_options = { include_usage: true };
  } else {
    const system = messages
      .filter((message) => message.role === "system" || message.role === "developer")
      .map((message) => message.content)
      .join("\n");
    if (system) result.system = system;
    result.messages = messages
      .filter((message) => message.role !== "system" && message.role !== "developer")
      .map((message) => ({
        role: message.role === "tool" ? "user" : message.role,
        content:
          message.role === "tool"
            ? [{ type: "tool_result", tool_use_id: message.callId, content: message.content }]
            : [
                ...(message.content ? [{ type: "text", text: message.content }] : []),
                ...(message.calls ?? []).map((call) => ({
                  type: "tool_use",
                  id: call.id,
                  name: call.name,
                  input: JSON.parse(call.arguments || "{}"),
                })),
              ],
      }));
    if (tools.length)
      result.tools = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }));
  }
  return result;
}
function readResponsesOutput(body: JsonObject, reply: ArkReply) {
  if (body.status === "failed")
    throw new Error(text(object(body.error).message) || "Ark response failed");
  if (body.status === "incomplete") reply.stop = "length";
  for (const value of list(body.output)) {
    const item = object(value);
    if (item.type === "message") reply.content += content(item.content);
    else if (item.type === "function_call")
      reply.calls.push({
        id: text(item.call_id),
        name: text(item.name),
        arguments: text(item.arguments),
      });
    else if (item.type !== "reasoning")
      throw new Error(`Unsupported response item: ${text(item.type)}`);
  }
}
export function readArkReply(wire: WireApi, body: JsonObject): ArkReply {
  const usage = object(body.usage);
  const reply: ArkReply = {
    id: text(body.id) || "ark-response",
    model: text(body.model),
    content: "",
    calls: [],
    inputTokens: Number(usage.input_tokens ?? usage.prompt_tokens ?? 0),
    outputTokens: Number(usage.output_tokens ?? usage.completion_tokens ?? 0),
    stop: "stop",
  };
  if (wire === "responses") {
    readResponsesOutput(body, reply);
  } else if (wire === "chat_completions") {
    const choice = object(list(body.choices)[0]),
      message = object(choice.message);
    reply.content = message.content == null ? "" : content(message.content);
    reply.calls = calls(message.tool_calls);
    reply.stop = text(choice.finish_reason);
  } else {
    reply.stop = text(body.stop_reason);
    for (const value of list(body.content)) {
      const block = object(value);
      if (block.type === "text") reply.content += text(block.text);
      else if (block.type === "tool_use")
        reply.calls.push({
          id: text(block.id),
          name: text(block.name),
          arguments: JSON.stringify(block.input ?? {}),
        });
      else if (block.type !== "thinking" && block.type !== "redacted_thinking")
        throw new Error(`Unsupported reply block: ${text(block.type)}`);
    }
  }
  reply.stop = arkStopReason(reply, "chat_completions");
  return reply;
}
export function writeArkReply(wire: WireApi, reply: ArkReply): JsonObject {
  const usage = { input_tokens: reply.inputTokens, output_tokens: reply.outputTokens };
  if (wire === "responses")
    return {
      id: reply.id,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      status: arkStopReason(reply, wire) === "length" ? "incomplete" : "completed",
      ...(arkStopReason(reply, wire) === "length"
        ? { incomplete_details: { reason: "max_output_tokens" } }
        : {}),
      model: reply.model,
      output: [
        ...(reply.content
          ? [
              {
                type: "message",
                id: `${reply.id}-message`,
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: reply.content, annotations: [] }],
              },
            ]
          : []),
        ...reply.calls.map((call) => ({
          type: "function_call",
          id: call.id,
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
          status: "completed",
        })),
      ],
      output_text: reply.content,
      usage: { ...usage, total_tokens: reply.inputTokens + reply.outputTokens },
    };
  if (wire === "chat_completions")
    return {
      id: reply.id,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: reply.model,
      choices: [
        {
          index: 0,
          finish_reason: arkStopReason(reply, wire),
          message: {
            role: "assistant",
            content: reply.content || null,
            ...(reply.calls.length
              ? {
                  tool_calls: reply.calls.map((call) => ({
                    id: call.id,
                    type: "function",
                    function: { name: call.name, arguments: call.arguments },
                  })),
                }
              : {}),
          },
        },
      ],
      usage: {
        prompt_tokens: reply.inputTokens,
        completion_tokens: reply.outputTokens,
        total_tokens: reply.inputTokens + reply.outputTokens,
      },
    };
  return {
    id: reply.id,
    type: "message",
    role: "assistant",
    model: reply.model,
    content: [
      ...(reply.content ? [{ type: "text", text: reply.content }] : []),
      ...reply.calls.map((call) => ({
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: JSON.parse(call.arguments || "{}"),
      })),
    ],
    stop_reason: arkStopReason(reply, wire),
    stop_sequence: null,
    usage,
  };
}
