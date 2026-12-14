import { expect, test } from "vitest";
import { redactArkEvents } from "./ark-redaction.js";
import { arkSseEvents } from "./ark-stream.js";
async function* events(values: unknown[]) {
  for (const value of values) yield { event: "", data: JSON.stringify(value) };
}
test("redacts fragmented secrets in text and tool argument deltas", async () => {
  const input = [
    { type: "response.output_text.delta", delta: "before secret-" },
    { type: "response.output_text.delta", delta: "key after" },
    { type: "response.function_call_arguments.delta", item_id: "call", delta: '{"value":"secret-' },
    { type: "response.function_call_arguments.delta", item_id: "call", delta: 'key"}' },
    { type: "response.completed", response: { output_text: "before secret-key after" } },
  ];
  const output: string[] = [];
  for await (const event of redactArkEvents(events(input), ["secret-key"])) output.push(event.data);
  const text = output
    .slice(0, 2)
    .map((data) => JSON.parse(data).delta)
    .join("");
  expect(text).toBe("before [redacted] after");
  const args = output
    .slice(2, 4)
    .map((data) => JSON.parse(data).delta)
    .join("");
  expect(JSON.parse(args)).toEqual({ value: "[redacted]" });
  expect(output.join("")).not.toContain("secret-key");
});
test("flushes benign credential prefixes before the terminal event", async () => {
  const input = [
    { type: "response.output_text.delta", delta: "se" },
    { type: "response.completed", response: {} },
  ];
  const output: string[] = [];
  for await (const event of redactArkEvents(events(input), ["secret-key"])) output.push(event.data);
  expect(JSON.parse(output[1]!).delta).toBe("se");
  expect(JSON.parse(output[2]!).type).toBe("response.completed");
});
test("redacts a credential whose suffix repeats its prefix", async () => {
  const output: string[] = [];
  for await (const event of redactArkEvents(
    events([
      { type: "response.output_text.delta", delta: "before abc" },
      { type: "response.output_text.delta", delta: "ab" },
      { type: "response.completed", response: {} },
    ]),
    ["abcab"],
  ))
    output.push(event.data);
  expect(output.map((data) => JSON.parse(data).delta ?? "").join("")).toBe("before [redacted]");
});
test("rejects a complete oversized SSE event before yielding it", async () => {
  const data = new TextEncoder().encode(`data: ${"x".repeat(17 * 1024 * 1024)}\n\n`);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  await expect(arkSseEvents(body).next()).rejects.toThrow("event exceeds size limit");
});
test("flushes text before its done event with unique sequence numbers", async () => {
  const output: Record<string, unknown>[] = [];
  for await (const event of redactArkEvents(
    events([
      { type: "response.output_text.delta", item_id: "a", delta: "se", sequence_number: 0 },
      { type: "response.output_text.done", item_id: "a", text: "se", sequence_number: 1 },
      { type: "response.output_item.done", output_index: 0, item: { id: "a" }, sequence_number: 2 },
      { type: "response.completed", response: {}, sequence_number: 3 },
    ]),
    ["secret-key"],
  ))
    output.push(JSON.parse(event.data));
  const done = output.findIndex((value) => value.type === "response.output_text.done");
  expect(
    output
      .slice(0, done)
      .map((value) => value.delta ?? "")
      .join(""),
  ).toBe("se");
  expect(output.slice(done).filter((value) => value.type === "response.output_text.delta")).toEqual(
    [],
  );
  expect(output.map((value) => value.sequence_number)).toEqual(output.map((_, index) => index));
});
test("keeps tool argument buffers stable when their array positions change", async () => {
  const output: {
    choices: { delta: { tool_calls: { index: number; function: { arguments?: string } }[] } }[];
  }[] = [];
  for await (const event of redactArkEvents(
    events([
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, id: "a", function: { name: "first", arguments: "{}" } },
                { index: 1, id: "b", function: { name: "second", arguments: '{"value":"se' } },
              ],
            },
          },
        ],
      },
      {
        choices: [
          { index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: 'al"}' } }] } },
        ],
      },
    ]),
    ["secret-key"],
  ))
    output.push(JSON.parse(event.data));
  const args = output
    .flatMap((value) => value.choices[0].delta.tool_calls)
    .filter((call) => call.index === 1)
    .map((call) => call.function.arguments ?? "")
    .join("");
  expect(JSON.parse(args)).toEqual({ value: "seal" });
});
