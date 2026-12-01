import { describe, expect, it } from "vitest";
import { DoubaoStreamMapper, parseDoubaoModels, parseDoubaoHistory } from "./protocol.js";

describe("Doubao protocol", () => {
  it("keeps truncated native tool input/results visible without inventing data", () => {
    const mapper = new DoubaoStreamMapper();
    const started = mapper.consume({
      type: "assistant",
      message: {
        id: "m",
        content: [
          {
            type: "tool_use",
            id: "t",
            name: "Read",
            input_status: "truncated",
          },
        ],
      },
    });
    expect(started.items[0]).toMatchObject({
      type: "tool_call",
      status: "running",
      metadata: { inputStatus: "truncated" },
    });
    const ended = mapper.consume({
      type: "user",
      message: {
        id: "r",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t",
            content_status: "truncated",
            is_error: false,
          },
        ],
      },
    });
    expect(ended.items[0]).toMatchObject({
      type: "tool_call",
      status: "completed",
      metadata: { inputStatus: "truncated", outputStatus: "truncated" },
    });
    expect(ended.items[0]).not.toHaveProperty("detail.content");
  });
  it("emits deltas once per native message, preserving identical text across messages", () => {
    const mapper = new DoubaoStreamMapper();
    const delta = (id: string, text: string) => ({
      type: "stream_event",
      message_id: id,
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
    const snapshot = (id: string, text: string) => ({
      type: "assistant",
      message: { id, content: [{ type: "text", text }] },
    });
    expect(mapper.consume(delta("1", "he")).items).toEqual([
      { type: "assistant_message", messageId: "1", text: "he" },
    ]);
    expect(mapper.consume(snapshot("1", "hello")).items[0]).toMatchObject({ text: "llo" });
    expect(mapper.consume(snapshot("1", "hello")).items).toEqual([]);
    expect(mapper.consume(snapshot("2", "hello")).items[0]).toMatchObject({
      messageId: "2",
      text: "hello",
    });
  });

  it("maps tool results to the existing call, never to a user prompt", () => {
    const mapper = new DoubaoStreamMapper();
    mapper.consume({
      type: "assistant",
      message: {
        id: "m:tool_use:t",
        content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "/tmp/a" } }],
      },
    });
    const result = mapper.consume({
      type: "user",
      message: {
        id: "m:tool_result:t",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t",
            is_error: false,
            content: [{ type: "text", text: "file contents" }],
          },
        ],
      },
    });
    expect(result.items).toEqual([
      {
        type: "tool_call",
        callId: "t",
        name: "Read",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: "/tmp/a", content: "file contents" },
      },
    ]);
  });

  it("keeps streamed tool commentary when native snapshots collapse it to the final suffix", () => {
    const mapper = new DoubaoStreamMapper();
    const delta = (text: string) => ({
      type: "stream_event",
      message_id: "m",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
    const snapshot = (text: string) => ({
      type: "assistant",
      message: { id: "m", content: [{ type: "text", text }] },
    });
    mapper.consume(delta("Checking the fixture."));
    mapper.consume(delta("\n\nRead complete."));
    expect(mapper.consume(snapshot("Read complete.")).items).toEqual([]);
    expect(mapper.consume(snapshot("Read complete.")).items).toEqual([]);
    expect(mapper.consume(snapshot("Read complete. More")).items[0]).toMatchObject({
      text: " More",
    });
    expect(mapper.consume(delta(" Contents: OK")).items[0]).toMatchObject({
      text: " Contents: OK",
    });
    expect(mapper.consume(snapshot("Read complete. More Contents: OK")).items).toEqual([]);
    expect(
      mapper.consume({
        type: "result",
        message_id: "m",
        result: { type: "text", content: "Read complete. More Contents: OK" },
      }),
    ).toMatchObject({ items: [], terminal: { status: "completed" } });
  });

  it("keeps interaction-required failures and rejects divergent snapshots", () => {
    const mapper = new DoubaoStreamMapper();
    expect(
      new DoubaoStreamMapper().consume({
        type: "result",
        is_error: true,
        error: { code: "interaction_required" },
        errors: ["Please approve in Doubao"],
      }).terminal,
    ).toEqual({
      status: "failed",
      code: "interaction_required",
      error: "Please approve in Doubao",
    });
    mapper.consume({
      type: "assistant",
      message: {
        id: "m",
        content: [{ type: "text", text: "first" }],
      },
    });
    expect(() =>
      mapper.consume({
        type: "assistant",
        message: {
          id: "m",
          content: [{ type: "text", text: "changed" }],
        },
      }),
    ).toThrow(/snapshot/);
  });

  it("discovers native efforts and imports only available query/response history", () => {
    expect(
      parseDoubaoModels({
        result: {
          models: [
            {
              id: "doubao-test",
              name: "Test",
              is_default: true,
              efforts: ["low", "high"],
              default_effort: "low",
            },
          ],
        },
      })[0],
    ).toMatchObject({
      provider: "doubao",
      id: "doubao-test",
      isDefault: true,
      defaultThinkingOptionId: "low",
      thinkingOptions: [
        { id: "low", label: "low", isDefault: true },
        { id: "high", label: "high", isDefault: false },
      ],
    });
    expect(parseDoubaoHistory([{ query: "hi", response: "hello" }])).toEqual([
      { type: "user_message", messageId: "doubao:history:0:user", text: "hi" },
      { type: "assistant_message", messageId: "doubao:history:0:assistant", text: "hello" },
    ]);
    expect(() => parseDoubaoModels({ result: null })).toThrow();
  });
});
