import { expect, test } from "vitest";
import { convertArkRequest } from "./ark-wire.js";

test("groups parallel Responses calls into one assistant turn before Chat tool results", () => {
  const converted = convertArkRequest(
    "responses",
    "chat_completions",
    {
      input: [
        { role: "user", content: "Run both tools" },
        { type: "function_call", call_id: "a", name: "first", arguments: "{}" },
        { type: "function_call", call_id: "b", name: "second", arguments: "{}" },
        { type: "function_call_output", call_id: "a", output: "one" },
        { type: "function_call_output", call_id: "b", output: "two" },
      ],
    },
    "ep-example",
  );
  expect(converted.messages).toEqual([
    { role: "user", content: "Run both tools" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "a", type: "function", function: { name: "first", arguments: "{}" } },
        { id: "b", type: "function", function: { name: "second", arguments: "{}" } },
      ],
    },
    { role: "tool", content: "one", tool_call_id: "a" },
    { role: "tool", content: "two", tool_call_id: "b" },
  ]);
});
