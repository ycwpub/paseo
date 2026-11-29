import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { ManagedModelGateway } from "./managed-model-gateway.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

async function setup() {
  let enabled = true;
  const forward = vi.fn<typeof fetch>(
    async () =>
      new Response("event: message_stop\ndata: {}\n\n", {
        headers: { "content-type": "text/event-stream", "set-cookie": "not-forwarded" },
      }),
  );
  const gateway = new ManagedModelGateway({ enabled: () => enabled, fetch: forward });
  const server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => {
    gateway.close();
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  const lease = gateway.issueClaude({
    workspaceId: "workspace",
    port: address.port,
    apiKey: "host-only-key",
  });
  return { gateway, lease, forward, disable: () => (enabled = false) };
}

const message = {
  model: "claude-sonnet-4-6",
  max_tokens: 64,
  messages: [{ role: "user", content: [{ type: "text", text: "Say hello" }] }],
  tools: [{ name: "Read", description: "Read a file", input_schema: { type: "object" } }],
  stream: true,
};

function request(lease: { baseUrl: string; key: string }, body = message, path = "/v1/messages") {
  return fetch(`${lease.baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": lease.key,
      "anthropic-version": "2023-06-01",
      authorization: "Bearer never-forward-this",
      "x-custom-target": "https://relay.invalid",
    },
    body: JSON.stringify(body),
  });
}

test("streams a restricted message to the fixed model endpoint with Host-only auth", async () => {
  const { lease, forward } = await setup();
  const response = await request(lease);
  expect(response.status).toBe(200);
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(await response.text()).toContain("event: message_stop");
  expect(forward).toHaveBeenCalledOnce();
  const [target, init] = forward.mock.calls[0]!;
  expect(String(target)).toBe("https://api.anthropic.com/v1/messages");
  expect(init?.redirect).toBe("error");
  const headers = new Headers(init?.headers);
  expect(headers.get("x-api-key")).toBe("host-only-key");
  expect(headers.has("authorization")).toBe(false);
  expect(headers.has("x-custom-target")).toBe(false);
});

test("rejects hosted tools, remote inputs, extra paths, wrong keys, and revoked or disabled leases", async () => {
  const { gateway, lease, forward, disable } = await setup();
  for (const body of [
    { ...message, mcp_servers: [{ url: "https://fixture.invalid" }] },
    { ...message, container: "remote-container" },
    { ...message, tools: [{ type: "web_search_20250305", name: "web_search" }] },
    { ...message, tools: [{ ...message.tools[0], type: "web_search_20250305" }] },
    {
      ...message,
      messages: [
        {
          role: "user",
          content: [{ type: "image", source: { type: "url", url: "https://fixture.invalid" } }],
        },
      ],
    },
  ]) {
    expect((await request(lease, body as typeof message)).status).toBe(403);
  }
  expect((await request(lease, message, "/v1/files")).status).toBe(404);
  expect((await request({ ...lease, key: "wrong-key" })).status).toBe(403);
  expect((await fetch(`${lease.baseUrl}/v1/messages`, { method: "GET" })).status).toBe(403);
  gateway.revokeWorkspace("workspace");
  expect((await request(lease)).status).toBe(403);
  const active = gateway.issueClaude({
    workspaceId: "other",
    port: Number(new URL(lease.baseUrl).port),
    apiKey: "other",
  });
  disable();
  expect((await request(active)).status).toBe(403);
  expect(forward).not.toHaveBeenCalled();
});
