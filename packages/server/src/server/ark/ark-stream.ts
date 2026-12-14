import type { ServerResponse } from "node:http";
import type { WireApi } from "@getpaseo/protocol/ark-models";
import {
  object,
  list,
  text,
  readArkReply,
  writeArkReply,
  arkStopReason,
  type ArkReply,
  type ArkCall,
  type JsonObject,
} from "./ark-wire.js";
export async function waitArkDrain(response: ServerResponse): Promise<void> {
  if (response.destroyed) throw new Error("Ark client disconnected");
  if (!response.writableNeedDrain) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      response.off("drain", drain);
      response.off("close", close);
    };
    const drain = () => {
      cleanup();
      resolve();
    };
    const close = () => {
      cleanup();
      reject(new Error("Ark client disconnected"));
    };
    response.once("drain", drain);
    response.once("close", close);
  });
}

export async function* arkSseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader(),
    decoder = new TextDecoder();
  let buffer = "";
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      bytes += chunk.value?.byteLength ?? 0;
      if (bytes > 32 * 1024 * 1024) throw new Error("Upstream stream exceeds size limit");
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      buffer = buffer.replaceAll("\r\n", "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, end);
        if (Buffer.byteLength(block) > 16 * 1024 * 1024)
          throw new Error("Upstream stream event exceeds size limit");
        buffer = buffer.slice(end + 2);
        const lines = block.split("\n");
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data)
          yield {
            event:
              lines
                .find((line) => line.startsWith("event:"))
                ?.slice(6)
                .trim() ?? "",
            data,
          };
      }
      if (buffer.length > 16 * 1024 * 1024)
        throw new Error("Upstream stream event exceeds size limit");
      if (chunk.done) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // An aborted fetch has already canceled its body.
    } finally {
      reader.releaseLock();
    }
  }
}
export class ArkStreamWriter {
  private readonly sentCalls = new Map<
    string,
    { call: ArkCall; index: number; arguments: string }
  >();
  private sentText = "";
  private started = false;
  private sequence = 0;
  constructor(
    private readonly wire: WireApi,
    private readonly response: ServerResponse,
    private readonly id: string,
    private readonly model: string,
  ) {}
  drain() {
    return waitArkDrain(this.response);
  }
  private emit(type: string, value: JsonObject) {
    const event = { ...value };
    if (this.wire !== "chat_completions") event.type = type;
    if (this.wire === "responses") event.sequence_number = this.sequence++;
    this.response.write(
      `${this.wire === "chat_completions" ? "" : `event: ${type}\n`}data: ${JSON.stringify(event)}\n\n`,
    );
  }
  start() {
    if (this.started) return;
    this.started = true;
    this.response.setHeader("content-type", "text/event-stream");
    this.response.setHeader("cache-control", "no-cache");
    this.response.flushHeaders();
    if (this.wire === "messages") {
      this.emit("message_start", {
        message: {
          id: this.id,
          type: "message",
          role: "assistant",
          model: this.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      });
      this.emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    } else if (this.wire === "responses") {
      this.emit("response.created", {
        response: {
          id: this.id,
          object: "response",
          model: this.model,
          status: "in_progress",
          output: [],
        },
      });
      this.emit("response.output_item.added", {
        output_index: 0,
        item: {
          type: "message",
          id: `${this.id}-message`,
          role: "assistant",
          status: "in_progress",
          content: [],
        },
      });
      this.emit("response.content_part.added", {
        item_id: `${this.id}-message`,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      });
    } else this.chat({ role: "assistant", content: "" });
  }
  private chat(delta: JsonObject, finishReason: string | null = null, usage?: JsonObject) {
    this.emit("", {
      id: this.id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: this.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    });
  }
  appendText(delta: string) {
    if (!delta) return;
    this.start();
    this.sentText += delta;
    if (this.wire === "messages")
      this.emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: delta } });
    else if (this.wire === "responses")
      this.emit("response.output_text.delta", {
        item_id: `${this.id}-message`,
        output_index: 0,
        content_index: 0,
        delta,
      });
    else this.chat({ content: delta });
  }
  appendCall(call: ArkCall, delta: string, completeName = true) {
    // Messages tool names are immutable once their block starts. Chat names arrive in fragments,
    // so defer those tool blocks until finish() has the complete calls; text still streams normally.
    if (this.wire === "messages" && !completeName) return;
    this.start();
    let held = this.sentCalls.get(call.id);
    if (!held) {
      held = { call: { ...call }, index: this.sentCalls.size + 1, arguments: "" };
      this.sentCalls.set(call.id, held);
      if (this.wire === "messages")
        this.emit("content_block_start", {
          index: held.index,
          content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
        });
      else if (this.wire === "responses")
        this.emit("response.output_item.added", {
          output_index: held.index,
          item: {
            type: "function_call",
            id: call.id,
            call_id: call.id,
            name: call.name,
            arguments: "",
            status: "in_progress",
          },
        });
      else
        this.chat({
          tool_calls: [
            {
              index: held.index - 1,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: "" },
            },
          ],
        });
    }
    held.call = { ...call };
    if (!delta) return;
    held.arguments += delta;
    if (this.wire === "messages")
      this.emit("content_block_delta", {
        index: held.index,
        delta: { type: "input_json_delta", partial_json: delta },
      });
    else if (this.wire === "responses")
      this.emit("response.function_call_arguments.delta", {
        item_id: call.id,
        output_index: held.index,
        delta,
      });
    else this.chat({ tool_calls: [{ index: held.index - 1, function: { arguments: delta } }] });
  }
  finish(reply: ArkReply) {
    this.start();
    if (reply.content.startsWith(this.sentText))
      this.appendText(reply.content.slice(this.sentText.length));
    for (const call of reply.calls) {
      const sent = this.sentCalls.get(call.id)?.arguments ?? "";
      this.appendCall(
        call,
        call.arguments.startsWith(sent) ? call.arguments.slice(sent.length) : "",
      );
    }
    if (this.wire === "messages") {
      this.emit("content_block_stop", { index: 0 });
      for (const held of this.sentCalls.values())
        this.emit("content_block_stop", { index: held.index });
      this.emit("message_delta", {
        delta: { stop_reason: arkStopReason(reply, this.wire), stop_sequence: null },
        usage: { input_tokens: reply.inputTokens, output_tokens: reply.outputTokens },
      });
      this.emit("message_stop", {});
    } else if (this.wire === "responses") {
      this.emit("response.output_text.done", {
        item_id: `${this.id}-message`,
        output_index: 0,
        content_index: 0,
        text: reply.content,
      });
      this.emit("response.content_part.done", {
        item_id: `${this.id}-message`,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: reply.content, annotations: [] },
      });
      this.emit("response.output_item.done", {
        output_index: 0,
        item: {
          id: `${this.id}-message`,
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: reply.content, annotations: [] }],
        },
      });
      for (const held of this.sentCalls.values()) {
        this.emit("response.function_call_arguments.done", {
          item_id: held.call.id,
          output_index: held.index,
          arguments: held.arguments,
        });
        this.emit("response.output_item.done", {
          output_index: held.index,
          item: {
            id: held.call.id,
            type: "function_call",
            call_id: held.call.id,
            name: held.call.name,
            arguments: held.arguments,
            status: "completed",
          },
        });
      }
      this.emit(
        arkStopReason(reply, this.wire) === "length" ? "response.incomplete" : "response.completed",
        {
          response: {
            ...writeArkReply("responses", { ...reply, id: this.id, model: this.model }),
            output: [
              {
                id: `${this.id}-message`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: reply.content, annotations: [] }],
              },
              ...Array.from(this.sentCalls.values(), (held) => ({
                id: held.call.id,
                type: "function_call",
                call_id: held.call.id,
                name: held.call.name,
                arguments: held.arguments,
                status: "completed",
              })),
            ],
          },
        },
      );
    } else {
      this.chat({}, arkStopReason(reply, this.wire), {
        prompt_tokens: reply.inputTokens,
        completion_tokens: reply.outputTokens,
        total_tokens: reply.inputTokens + reply.outputTokens,
      });
      this.response.write("data: [DONE]\n\n");
    }
    this.response.end();
  }
}
class ArkStreamReader {
  readonly reply: ArkReply = {
    id: "ark-response",
    model: "",
    content: "",
    calls: [],
    inputTokens: 0,
    outputTokens: 0,
    stop: "stop",
  };
  private readonly callMap = new Map<string, ArkCall>();
  private readonly blockCalls = new Map<number, ArkCall>();
  constructor(private readonly writer: ArkStreamWriter) {}
  responses(data: JsonObject, type: string): ArkReply | undefined {
    const { reply, writer, callMap } = this;
    if (type === "response.completed" || type === "response.incomplete")
      return readArkReply("responses", object(data.response));
    if (type === "response.output_text.delta") {
      const delta = text(data.delta);
      reply.content += delta;
      writer.appendText(delta);
    }
    if (type === "response.output_item.added") {
      const item = object(data.item);
      if (item.type === "function_call") {
        const call = {
          id: text(item.call_id) || text(item.id),
          name: text(item.name),
          arguments: text(item.arguments),
        };
        callMap.set(text(item.id), call);
        writer.appendCall(call, call.arguments);
      }
    }
    if (type === "response.function_call_arguments.delta") {
      const call = callMap.get(text(data.item_id));
      if (!call) throw new Error("Tool argument delta has no corresponding call");
      const delta = text(data.delta);
      call.arguments += delta;
      writer.appendCall(call, delta);
    }
    return undefined;
  }
  chat(data: JsonObject) {
    const { reply, writer, blockCalls } = this;
    reply.id = text(data.id) || reply.id;
    reply.model = text(data.model) || reply.model;
    const choice = object(list(data.choices)[0]),
      delta = object(choice.delta);
    const piece = text(delta.content);
    reply.content += piece;
    writer.appendText(piece);
    for (const value of list(delta.tool_calls)) {
      const item = object(value),
        fn = object(item.function),
        index = Number(item.index ?? 0);
      let call = blockCalls.get(index);
      if (!call) {
        call = { id: "", name: "", arguments: "" };
        blockCalls.set(index, call);
      }
      call.id ||= text(item.id);
      call.name += text(fn.name);
      const args = text(fn.arguments);
      call.arguments += args;
      if (call.id && call.name) writer.appendCall(call, args, false);
    }
    const usage = object(data.usage);
    reply.inputTokens = Number(usage.prompt_tokens ?? reply.inputTokens);
    reply.outputTokens = Number(usage.completion_tokens ?? reply.outputTokens);
    if (choice.finish_reason) reply.stop = text(choice.finish_reason);
  }
  messages(data: JsonObject, type: string) {
    const { reply, writer, blockCalls } = this;
    if (type === "message_start") {
      const message = object(data.message);
      reply.id = text(message.id);
      reply.model = text(message.model);
      reply.inputTokens = Number(object(message.usage).input_tokens ?? 0);
    }
    if (type === "content_block_start") {
      const block = object(data.content_block);
      if (block.type === "tool_use") {
        const call = { id: text(block.id), name: text(block.name), arguments: "" };
        blockCalls.set(Number(data.index), call);
        writer.appendCall(call, "");
      }
    }
    if (type === "content_block_delta") {
      const delta = object(data.delta);
      if (delta.type === "text_delta") {
        const piece = text(delta.text);
        reply.content += piece;
        writer.appendText(piece);
      } else if (delta.type === "input_json_delta") {
        const call = blockCalls.get(Number(data.index));
        if (!call) throw new Error("Tool delta has no corresponding block");
        const piece = text(delta.partial_json);
        call.arguments += piece;
        writer.appendCall(call, piece);
      }
    }
    if (type === "message_delta")
      reply.outputTokens = Number(object(data.usage).output_tokens ?? reply.outputTokens);
    if (type === "message_delta") reply.stop = text(object(data.delta).stop_reason) || reply.stop;
  }
  finish() {
    this.reply.calls = [...this.callMap.values(), ...this.blockCalls.values()];
    return this.reply;
  }
}
export async function convertArkStream(
  source: WireApi,
  upstream: Response,
  writer: ArkStreamWriter,
  events?: AsyncIterable<{ event: string; data: string }>,
): Promise<ArkReply> {
  if (!upstream.body) throw new Error("Empty upstream stream");
  const reader = new ArkStreamReader(writer);
  let completed = false;
  for await (const event of events ?? arkSseEvents(upstream.body)) {
    if (event.data === "[DONE]") {
      completed = true;
      break;
    }
    const data = object(JSON.parse(event.data));
    const type = text(data.type) || event.event;
    if (data.error || type === "error" || type === "response.failed")
      throw new Error(text(object(data.error).message) || "Upstream stream failed");
    if (source === "responses") {
      const reply = reader.responses(data, type);
      if (reply) return reply;
    } else if (source === "chat_completions") reader.chat(data);
    else {
      reader.messages(data, type);
      if (type === "message_stop") {
        completed = true;
        break;
      }
    }
    await writer.drain();
  }
  if (!completed) throw new Error("Upstream stream ended before completion");
  return reader.finish();
}
