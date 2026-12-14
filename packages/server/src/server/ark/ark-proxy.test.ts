import { createServer } from "node:http";
import { writeArkReply } from "./ark-wire.js";
import { afterEach, expect, test, vi } from "vitest";
import { startArkProxy } from "./ark-proxy.js";
import type { WireApi } from "@getpaseo/protocol/ark-models";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});
async function upstream(wire: WireApi, stream = false) {
  const seen: { path?: string; body?: Record<string, unknown>; auth?: string } = {};
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    Object.assign(seen, {
      path: req.url,
      body: JSON.parse(body),
      auth: req.headers.authorization ?? req.headers["x-api-key"],
    });
    const result = writeArkReply(wire, {
      id: "resp-1",
      model: "underlying-model",
      content: "hello",
      calls: [{ id: "call-1", name: "probe", arguments: '{"value":"ok"}' }],
      inputTokens: 11,
      outputTokens: 7,
      stop: "tool_calls",
    });
    res.setHeader("content-type", stream ? "text/event-stream" : "application/json");
    if (stream) {
      res.write(
        `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "resp-1", model: "underlying-model", output: [] } })}\n\n`,
      );
      res.end(
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: result })}\n\n`,
      );
    } else res.end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      }),
  );
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}/v3`, seen, server };
}
const paths = {
  responses: "/responses",
  chat_completions: "/chat/completions",
  messages: "/messages",
};
const requests = {
  responses: {
    input: [
      { role: "user", content: "hello" },
      { type: "function_call", call_id: "previous", name: "probe", arguments: "{}" },
      { type: "function_call_output", call_id: "previous", output: "ok" },
    ],
    tools: [{ type: "function", name: "probe", parameters: { type: "object" } }],
  },
  chat_completions: {
    messages: [
      { role: "user", content: "hello" },
      {
        role: "assistant",
        tool_calls: [
          { id: "previous", type: "function", function: { name: "probe", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "previous", content: "ok" },
    ],
    tools: [{ type: "function", function: { name: "probe", parameters: { type: "object" } } }],
  },
  messages: {
    messages: [
      { role: "user", content: "hello" },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "previous", name: "probe", input: {} }],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "previous", content: "ok" }] },
    ],
    tools: [{ name: "probe", input_schema: { type: "object" } }],
    max_tokens: 512,
  },
};
for (const source of Object.keys(paths) as WireApi[])
  for (const target of Object.keys(paths) as WireApi[]) {
    test(`converts ${source} to ${target} and preserves text, tools, results and usage`, async () => {
      const remote = await upstream(target);
      const proxy = await startArkProxy({
        ...remote,
        wireApi: target,
        endpoint: "ep-example",
        apiKey: "upstream-secret",
      });
      cleanup.push(proxy.close);
      const response = await fetch(`${proxy.baseUrl}${paths[source]}`, {
        method: "POST",
        headers: { authorization: `Bearer ${proxy.token}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "wrong-model", ...requests[source] }),
      });
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(JSON.stringify(result)).toContain("hello");
      expect(JSON.stringify(result)).toContain("call-1");
      expect(JSON.stringify(result)).toContain("11");
      expect(remote.seen.path).toBe(`/v3${paths[target]}`);
      expect(remote.seen.body?.model).toBe("ep-example");
      expect(remote.seen.auth).toMatch(/upstream-secret/);
      expect(JSON.stringify(remote.seen.body)).toContain("previous");
      expect(JSON.stringify(remote.seen.body)).toContain("ok");
      expect(JSON.stringify(result)).not.toContain("upstream-secret");
    });
  }
test("requires a loopback token and rejects unknown routes", async () => {
  const remote = await upstream("responses");
  const proxy = await startArkProxy({
    ...remote,
    wireApi: "responses",
    endpoint: "ep-example",
    apiKey: "secret",
  });
  cleanup.push(proxy.close);
  expect((await fetch(`${proxy.baseUrl}/responses`, { method: "POST", body: "{}" })).status).toBe(
    401,
  );
  expect(
    (
      await fetch(`${proxy.baseUrl}/unknown`, {
        headers: { authorization: `Bearer ${proxy.token}` },
      })
    ).status,
  ).toBe(404);
});
test("emits Anthropic streaming text and tool events from a Responses stream", async () => {
  const remote = await upstream("responses", true);
  const proxy = await startArkProxy({
    ...remote,
    wireApi: "responses",
    endpoint: "ep-example",
    apiKey: "secret",
  });
  cleanup.push(proxy.close);
  const response = await fetch(`${proxy.baseUrl}/messages`, {
    method: "POST",
    headers: { "x-api-key": proxy.token, "content-type": "application/json" },
    body: JSON.stringify({ ...requests.messages, stream: true }),
  });
  const text = await response.text();
  expect(text).toContain("message_start");
  expect(text).toContain("text_delta");
  expect(text).toContain("input_json_delta");
  expect(text).toContain("message_stop");
  expect(text).toContain("hello");
});
for (const source of Object.keys(paths) as WireApi[])
  test(`${source} stream redacts fragmented credentials before forwarding`, async () => {
    const remote = await upstream("responses");
    remote.server.removeAllListeners("request");
    remote.server.on("request", async (req, res) => {
      for await (const _chunk of req) {
        /* consume request */
      }
      const reply = writeArkReply("responses", {
        id: "resp-redaction",
        model: "underlying-model",
        content: "before secret-key after",
        calls: [],
        inputTokens: 1,
        outputTokens: 1,
        stop: "stop",
      });
      res.setHeader("content-type", "text/event-stream");
      for (const event of [
        { type: "response.output_text.delta", delta: "before secret-" },
        { type: "response.output_text.delta", delta: "key after" },
        { type: "response.completed", response: reply },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
    const proxy = await startArkProxy({
      ...remote,
      wireApi: "responses",
      endpoint: "ep-example",
      apiKey: "secret-key",
    });
    cleanup.push(proxy.close);
    const response = await fetch(`${proxy.baseUrl}${paths[source]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${proxy.token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...requests[source], stream: true }),
    });
    const output = await response.text();
    expect(response.status).toBe(200);
    expect(output).not.toContain("secret-key");
    expect(output).toContain("[redacted]");
    expect(output).toContain("after");
  });
test.each(["responses", "messages"] as const)(
  "translated %s completion preserves tool names and identities",
  async (source) => {
    const remote = await upstream("chat_completions");
    remote.server.removeAllListeners("request");
    remote.server.on("request", async (req, res) => {
      for await (const _chunk of req) {
        /* consume request */
      }
      res.setHeader("content-type", "text/event-stream");
      res.write(
        `data: ${JSON.stringify({
          id: "upstream-chat",
          model: "upstream-model",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call",
                    type: "function",
                    function: { name: "pro", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: "upstream-chat",
          model: "upstream-model",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { name: "be", arguments: "" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });
    const proxy = await startArkProxy({
      ...remote,
      wireApi: "chat_completions",
      endpoint: "ep-example",
      apiKey: "upstream-secret",
    });
    cleanup.push(proxy.close);
    const response = await fetch(`${proxy.baseUrl}${paths[source]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${proxy.token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...requests[source], stream: true }),
    });
    const events = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)));
    if (source === "messages") {
      expect(
        events.find(
          (event) =>
            event.type === "content_block_start" && event.content_block.type === "tool_use",
        ).content_block.name,
      ).toBe("probe");
      const args = events
        .filter(
          (event) =>
            event.type === "content_block_delta" && event.delta.type === "input_json_delta",
        )
        .map((event) => event.delta.partial_json)
        .join("");
      expect(JSON.parse(args)).toEqual({});
      return;
    }
    const created = events.find((event) => event.type === "response.created");
    const completed = events.find((event) => event.type === "response.completed");
    expect(completed.response.id).toBe(created.response.id);
    expect(completed.response.model).toBe(created.response.model);
    const added = events.filter((event) => event.type === "response.output_item.added");
    expect(added).toHaveLength(2);
    for (const event of added)
      expect(completed.response.output[event.output_index].id).toBe(event.item.id);
    expect(completed.response.output[1]).toMatchObject({
      type: "function_call",
      name: "probe",
      arguments: "{}",
    });
  },
);
for (const source of ["responses", "messages"] as const)
  test(`${source} completion closes an upstream SSE body that stays open`, async () => {
    const remote = await upstream("responses");
    let closed = false;
    remote.server.removeAllListeners("request");
    remote.server.on("request", async (req, res) => {
      for await (const _chunk of req) {
        /* consume request */
      }
      res.on("close", () => {
        closed = true;
      });
      res.setHeader("content-type", "text/event-stream");
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: writeArkReply("responses", {
            id: "resp",
            model: "ep-example",
            content: "hello",
            calls: [],
            inputTokens: 1,
            outputTokens: 1,
            stop: "stop",
          }),
        })}\n\n`,
      );
    });
    const proxy = await startArkProxy({
      ...remote,
      wireApi: "responses",
      endpoint: "ep-example",
      apiKey: "upstream-secret",
    });
    cleanup.push(proxy.close);
    const response = await fetch(`${proxy.baseUrl}${paths[source]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${proxy.token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...requests[source], stream: true }),
    });
    expect(await response.text()).toContain("hello");
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 2000 });
  });
