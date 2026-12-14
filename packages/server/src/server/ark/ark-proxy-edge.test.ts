import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, expect, test } from "vitest";
import { startArkProxy } from "./ark-proxy.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
});
async function fixture(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const port = (server.address() as { port: number }).port;
  const proxy = await startArkProxy({
    baseUrl: `http://127.0.0.1:${port}/v3`,
    wireApi: "responses",
    endpoint: "ep-fixture",
    apiKey: "secret-upstream-key",
  });
  cleanups.push(proxy.close);
  const request = (body: unknown, signal?: AbortSignal) =>
    fetch(`${proxy.baseUrl}/messages`, {
      method: "POST",
      headers: { "x-api-key": proxy.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  return { proxy, request };
}
const input = { messages: [{ role: "user", content: "hello" }], max_tokens: 100, stream: true };
test("streams text before completion and preserves multiple fragmented tool calls", async () => {
  let complete!: () => void;
  const finished = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const { request } = await fixture((_req, res) => {
    res.setHeader("content-type", "text/event-stream");
    const emit = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit("response.output_text.delta", { delta: "early" });
    for (const id of ["a", "b"]) {
      emit("response.output_item.added", {
        item: {
          type: "function_call",
          id: `item-${id}`,
          call_id: id,
          name: "probe",
          arguments: "",
        },
      });
      emit("response.function_call_arguments.delta", { item_id: `item-${id}`, delta: '{"value":' });
      emit("response.function_call_arguments.delta", { item_id: `item-${id}`, delta: '"ok"}' });
    }
    const finalCalls = ["a", "b"].map((id) => ({
      type: "function_call",
      id: `item-${id}`,
      call_id: id,
      name: "probe",
      arguments: '{"value":"ok"}',
    }));
    void finished.then(() => {
      emit("response.completed", {
        response: {
          id: "resp",
          model: "ep-fixture",
          output: [
            { type: "message", content: [{ type: "output_text", text: "early" }] },
            ...finalCalls,
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      });
      res.end();
      return undefined;
    });
  });
  const response = await request(input);
  const reader = response.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(first).toContain("early");
  expect(first).not.toContain("message_stop");
  complete();
  let all = first;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    all += new TextDecoder().decode(chunk.value);
  }
  expect(all.match(/"type":"tool_use"/g)).toHaveLength(2);
  expect(all).toContain('"id":"a"');
  expect(all).toContain('"id":"b"');
  expect(all).toContain("message_stop");
  expect(all).toContain('"input_tokens":10');
});
test("redacts upstream failures and preserves status", async () => {
  const { request, proxy } = await fixture((_req, res) => {
    res.statusCode = 429;
    res.end("secret-upstream-key rejected");
  });
  const response = await request(input);
  expect(response.status).toBe(429);
  const message = await response.text();
  expect(message).toContain("[redacted]");
  expect(message).not.toContain("secret-upstream-key");
  expect(message).not.toContain(proxy.token);
});
test("rejects oversized and unsupported bodies without contacting upstream", async () => {
  let calls = 0;
  const { request } = await fixture((_req, res) => {
    calls++;
    res.end("{}");
  });
  const oversized = await request({
    ...input,
    messages: [{ role: "user", content: "x".repeat(8 * 1024 * 1024) }],
  });
  expect(oversized.status).toBe(413);
  const unsupported = await request({
    ...input,
    messages: [{ role: "user", content: [{ type: "image", source: {} }] }],
  });
  expect(unsupported.status).toBe(400);
  expect(calls).toBe(0);
});
test("cancels upstream when downstream disconnects", async () => {
  let disconnected!: () => void;
  const closed = new Promise<void>((resolve) => {
    disconnected = resolve;
  });
  const { request } = await fixture((_req, res) => {
    res.setHeader("content-type", "text/event-stream");
    res.write(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"started"}\n\n',
    );
    res.once("close", disconnected);
  });
  const controller = new AbortController();
  const response = await request(input, controller.signal);
  await response.body!.getReader().read();
  controller.abort();
  await closed;
});
test("reports truncated streams as errors without a successful completion", async () => {
  const { request } = await fixture((_req, res) => {
    res.setHeader("content-type", "text/event-stream");
    res.end(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"partial"}\n\n',
    );
  });
  const body = await (await request(input)).text();
  expect(body).toContain("ended before completion");
  expect(body).not.toContain("message_stop");
});
