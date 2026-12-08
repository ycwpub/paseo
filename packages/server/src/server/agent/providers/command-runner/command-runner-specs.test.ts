import { describe, expect, test } from "vitest";

import {
  COMMAND_RUNNER_REDUCE_FINAL,
  getCommandRunnerProviderSpec,
} from "./command-runner-specs.js";

describe("CommandRunnerProviderSpec reduceFinal 语义", () => {
  test("mir 缺省（无 reduceFinal），最终回答原样返回累积文本", () => {
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    // mir 的 stdout 全文即最终回答，无需 reducer；缺省时调用侧原样返回累积文本。
    expect(spec?.reduceFinal).toBeUndefined();
  });

  test("mojo 只取最后一个 result 事件的 result 文本，忽略中间 text/text_delta", () => {
    const rawOutput = [
      JSON.stringify({ type: "text_delta", text: "Hel" }),
      JSON.stringify({ type: "text", text: "lo" }),
      JSON.stringify({ type: "result", status: "ok", result: "done", session_id: "s1" }),
    ].join("\n");
    expect(COMMAND_RUNNER_REDUCE_FINAL.mojo(rawOutput)).toBe("done");
  });

  test("mojo 多个 result 事件时取最后一个", () => {
    const rawOutput = [
      JSON.stringify({ type: "result", status: "ok", result: "first" }),
      JSON.stringify({ type: "result", status: "ok", result: "second" }),
    ].join("\n");
    expect(COMMAND_RUNNER_REDUCE_FINAL.mojo(rawOutput)).toBe("second");
  });

  test("mojo 无 result 事件时以全量 text 兜底（text/text_delta 拼接）", () => {
    const rawOutput = [
      JSON.stringify({ type: "text_delta", text: "a" }),
      JSON.stringify({ type: "text", text: "b" }),
    ].join("\n");
    expect(COMMAND_RUNNER_REDUCE_FINAL.mojo(rawOutput)).toBe("a\nb");
  });

  test("mojo 无 result 且无 text 时返回空串", () => {
    expect(COMMAND_RUNNER_REDUCE_FINAL.mojo("not-a-json-line\n")).toBe("");
  });

  test("dsh 取最后一条 assistant/message，多个 text block 无分隔拼接", () => {
    const rawOutput = [
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          event: {
            type: "assistant/message",
            data: { message: { content: [{ type: "text", text: "step one" }] } },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          event: {
            type: "assistant/message",
            data: {
              message: {
                content: [
                  { type: "text", text: "ab" },
                  { type: "text", text: "cd" },
                ],
              },
            },
          },
        },
      }),
    ].join("\n");
    expect(COMMAND_RUNNER_REDUCE_FINAL.dsh(rawOutput)).toBe("abcd");
  });

  test("dsh 忽略非 assistant/message 通知与非法行", () => {
    const rawOutput = [
      "not-a-json-line",
      JSON.stringify({ jsonrpc: "2.0", method: "session.status", params: { status: "idle" } }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          event: {
            type: "assistant/message",
            data: { message: { content: [{ type: "text", text: "final" }] } },
          },
        },
      }),
    ].join("\n");
    expect(COMMAND_RUNNER_REDUCE_FINAL.dsh(rawOutput)).toBe("final");
  });

  test("dsh 无 assistant/message 时返回空串", () => {
    expect(
      COMMAND_RUNNER_REDUCE_FINAL.dsh(
        JSON.stringify({ jsonrpc: "2.0", method: "session.status", params: { status: "idle" } }),
      ),
    ).toBe("");
  });
});
