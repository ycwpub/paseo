import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isArkOverloadError } from "../agent/ark-overload-auto-continue.js";

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), "aggregator-runner.mjs");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(20);
  }
}

function sse(events: Array<[string, Record<string, unknown>]>): string {
  return events
    .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    .join("");
}

function responsesSse(totalTokens: number): string {
  const output = [
    {
      type: "message",
      id: "message-test",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "ok", annotations: [] }],
    },
  ];
  return sse([
    ["response.created", { response: { id: "resp-mock", status: "in_progress", output: [] } }],
    ["response.output_item.added", { output_index: 0, item: output[0] }],
    ["response.output_item.done", { output_index: 0, item: output[0] }],
    [
      "response.completed",
      {
        response: {
          id: "resp-mock",
          object: "response",
          status: "completed",
          output,
          usage: {
            input_tokens: Math.max(0, totalTokens - 4),
            output_tokens: 4,
            total_tokens: totalTokens,
          },
        },
      },
    ],
  ]);
}

function messagesSse(totalInput: number, outputTokens: number): string {
  return sse([
    [
      "message_start",
      {
        message: {
          id: "msg-mock",
          type: "message",
          role: "assistant",
          model: "ep-test",
          content: [],
          stop_reason: null,
          usage: {
            input_tokens: totalInput - 2,
            cache_read_input_tokens: 2,
            output_tokens: 1,
          },
        },
      },
    ],
    ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } }],
    ["content_block_stop", { index: 0 }],
    [
      "message_delta",
      {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: outputTokens },
      },
    ],
    ["message_stop", {}],
  ]);
}

function chatSse(totalTokens: number): string {
  const base = {
    id: "chat-mock",
    object: "chat.completion.chunk",
    created: 1,
    model: "ep-test",
  };
  return [
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: "ok" } }] })}\n\n`,
    `data: ${JSON.stringify({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: totalTokens - 3, completion_tokens: 3, total_tokens: totalTokens },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

interface MockUpstream {
  port: number;
  captured: Array<{ url: string; body: string }>;
  close: () => Promise<void>;
}

async function startMockUpstream(
  respond: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>,
): Promise<MockUpstream> {
  const captured: Array<{ url: string; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      captured.push({ url: req.url || "/", body });
      void Promise.resolve(respond(req, res, body)).catch((error) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(String(error));
        } else {
          res.destroy();
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    captured,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function trackResponseClose(res: ServerResponse, closed: Set<number>, id: number): void {
  res.on("close", () => {
    closed.add(id);
  });
}

interface RunnerHandle {
  baseUrl: string;
  entries: () => Array<Record<string, unknown>>;
  waitForLog: (
    predicate: (entry: Record<string, unknown>) => boolean,
    label: string,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
  logLines: () => string;
  close: () => Promise<void>;
}

async function startRunner(input: {
  runtime: Record<string, unknown>;
  env?: Record<string, string>;
}): Promise<RunnerHandle> {
  const dir = await mkdtemp(path.join(tmpdir(), "agg-quota-"));
  const runtimePath = path.join(dir, "runtime.json");
  await writeFile(runtimePath, JSON.stringify(input.runtime), { mode: 0o600 });
  const child: ChildProcess = spawn(process.execPath, [RUNNER], {
    env: {
      ...process.env,
      AGGREGATOR_RUNTIME: runtimePath,
      AGGREGATOR_PORT: String(input.runtime.port),
      ...input.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const baseUrl = `http://127.0.0.1:${input.runtime.port}`;
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      child.kill("SIGTERM");
      throw new Error(
        `runner did not become healthy: ${stderr.slice(-1000)} ${stdout.slice(-1000)}`,
      );
    }
    await sleep(50);
  }
  const entries = () =>
    stdout
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return { raw: line };
        }
      });
  return {
    baseUrl,
    entries,
    logLines: () => stdout,
    waitForLog: async (predicate, label, timeoutMs = 3000) => {
      let found: Record<string, unknown> | undefined;
      await waitUntil(
        () => {
          found = entries().find(predicate);
          return found !== undefined;
        },
        timeoutMs,
        label,
      );
      return found!;
    },
    close: async () => {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => {});
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function quotaConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    maxWaitMs: 2000,
    safetyRatio: 1,
    outputReserveTokens: 80,
    groups: [{ id: "g1", name: "Ark 额度", tpm: 100 }],
    coordinatorFallbackLocal: true,
    ...overrides,
  };
}

function runtimeConfig(input: {
  port: number;
  targetPort: number;
  quota: unknown;
  routePattern?: string;
}) {
  return {
    host: "127.0.0.1",
    port: input.port,
    maxBodyBytes: 1024 * 1024,
    targets: [
      {
        id: "mock",
        name: "Mock Ark",
        baseUrl: `http://127.0.0.1:${input.targetPort}/v1`,
        wireApis: ["responses", "chat_completions", "messages"],
        auth: { type: "bearer", secret: "upstream-key" },
      },
    ],
    routes: [
      {
        id: "r1",
        name: "all",
        enabled: true,
        match: "wildcard",
        pattern: input.routePattern ?? "*",
        priority: 100,
        targetId: "mock",
        quotaGroupId: "g1",
      },
    ],
    defaultTargetId: "mock",
    quota: input.quota,
  };
}

const POST_JSON = (body: Record<string, unknown>) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("aggregator runner quota", () => {
  it("waits for quota and grants after the first request settles with lower usage", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(350);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runner = await startRunner({
      runtime: runtimeConfig({ port, targetPort: mock.port, quota: quotaConfig() }),
    });
    try {
      const first = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 1, 2000, "first upstream request");
      await runner.waitForLog((entry) => entry.msg === "quota granted", "first grant");

      const started = Date.now();
      const secondResponse = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      const elapsed = Date.now() - started;
      const second = await first;
      expect(second.status).toBe(200);
      expect(secondResponse.status).toBe(200);
      expect(elapsed).toBeGreaterThanOrEqual(250);
      await runner.waitForLog((entry) => entry.msg === "quota settle", "settle");
      await runner.waitForLog(
        (entry) => entry.msg === "quota granted" && Number(entry.waitedMs) > 0,
        "second grant",
      );
      expect(mock.captured).toHaveLength(2);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("returns protocol-compatible 429 after the wait timeout without charging", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(900);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runner = await startRunner({
      runtime: runtimeConfig({
        port,
        targetPort: mock.port,
        quota: quotaConfig({ maxWaitMs: 150, outputReserveTokens: 99 }),
      }),
    });
    try {
      const first = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 1, 2000, "first upstream request");

      const timedOut = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(timedOut.status).toBe(429);
      expect(timedOut.headers.get("retry-after")).toBe("1");
      const openaiBody = (await timedOut.json()) as {
        error: { type: string; message: string };
      };
      expect(openaiBody.error.type).toBe("rate_limit_error");
      expect(isArkOverloadError({ error: JSON.stringify(openaiBody) })).toBe(true);

      const messagesTimedOut = await fetch(
        `${runner.baseUrl}/v1/messages`,
        POST_JSON({ model: "ep-test", messages: [{ role: "user", content: "hi" }] }),
      );
      expect(messagesTimedOut.status).toBe(429);
      const anthropicBody = (await messagesTimedOut.json()) as {
        type: string;
        error: { type: string; message: string };
      };
      expect(anthropicBody.type).toBe("error");
      expect(anthropicBody.error.type).toBe("rate_limit_error");

      const firstResponse = await first;
      expect(firstResponse.status).toBe(200);
      expect(mock.captured).toHaveLength(1);
      const entries = runner.entries();
      expect(entries.filter((entry) => entry.msg === "quota timeout")).toHaveLength(2);
      expect(entries.filter((entry) => entry.msg === "quota settle")).toHaveLength(1);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("removes a cancelled waiter so it cannot consume a later grant", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(350);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runner = await startRunner({
      runtime: runtimeConfig({
        port,
        targetPort: mock.port,
        quota: quotaConfig({ maxWaitMs: 1200 }),
      }),
    });
    try {
      const first = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 1, 2000, "first upstream request");

      const controller = new AbortController();
      const cancelled = fetch(`${runner.baseUrl}/v1/responses`, {
        ...POST_JSON({ model: "ep-test", input: "hi" }),
        signal: controller.signal,
      });
      await runner.waitForLog((entry) => entry.msg === "quota wait", "queued waiter");
      controller.abort();
      await expect(cancelled).rejects.toThrow();

      const firstResponse = await first;
      expect(firstResponse.status).toBe(200);
      await runner.waitForLog((entry) => entry.msg === "quota settle", "settle");

      const third = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(third.status).toBe(200);
      const grants = runner.entries().filter((entry) => entry.msg === "quota granted");
      expect(grants).toHaveLength(2);
      expect(grants.every((entry) => entry.waitedMs === 0)).toBe(true);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("settles actual usage for Responses, Messages and Chat Completions streams", async () => {
    const mock = await startMockUpstream(async (req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (req.url?.includes("/messages")) {
        res.end(messagesSse(6, 5));
        return;
      }
      if (req.url?.includes("/chat/completions")) {
        res.end(chatSse(10));
        return;
      }
      res.end(responsesSse(17));
    });
    const port = await freePort();
    const runner = await startRunner({
      runtime: runtimeConfig({
        port,
        targetPort: mock.port,
        quota: quotaConfig({
          maxWaitMs: 500,
          outputReserveTokens: 10,
          groups: [{ id: "g1", name: "Ark 额度", tpm: 100000 }],
        }),
      }),
    });
    try {
      const responses = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(responses.status).toBe(200);
      const messages = await fetch(
        `${runner.baseUrl}/v1/messages`,
        POST_JSON({ model: "ep-test", messages: [{ role: "user", content: "hi" }] }),
      );
      expect(messages.status).toBe(200);
      const chat = await fetch(
        `${runner.baseUrl}/v1/chat/completions`,
        POST_JSON({ model: "ep-test", messages: [{ role: "user", content: "hi" }] }),
      );
      expect(chat.status).toBe(200);

      const settles = runner
        .entries()
        .filter((entry) => entry.msg === "quota settle")
        .map((entry) => entry.actual);
      expect(settles).toEqual([17, 11, 10]);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("releases the reservation when upstream returns 429", async () => {
    let calls = 0;
    const mock = await startMockUpstream(async (_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(429, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "too many requests" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runner = await startRunner({
      runtime: runtimeConfig({
        port,
        targetPort: mock.port,
        quota: quotaConfig({
          maxWaitMs: 200,
          outputReserveTokens: 99,
          groups: [{ id: "g1", name: "Ark 额度", tpm: 100 }],
        }),
      }),
    });
    try {
      const first = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(first.status).toBe(429);
      await runner.waitForLog(
        (entry) => entry.msg === "quota release" && entry.reason === "upstream_429",
        "upstream release",
      );
      const started = Date.now();
      const second = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(second.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(200);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("shares one ledger across two aggregators through the coordinator endpoint", async () => {
    const mockA = await startMockUpstream(async (_req, res) => {
      await sleep(400);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const mockB = await startMockUpstream(async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const portA = await freePort();
    const portB = await freePort();
    const secret = "shared-quota-secret";
    const runnerA = await startRunner({
      runtime: runtimeConfig({
        port: portA,
        targetPort: mockA.port,
        quota: quotaConfig({
          maxWaitMs: 1500,
          coordinatorSecret: secret,
        }),
      }),
    });
    const runnerB = await startRunner({
      runtime: runtimeConfig({
        port: portB,
        targetPort: mockB.port,
        quota: quotaConfig({
          maxWaitMs: 1500,
          coordinatorUrl: `http://127.0.0.1:${portA}`,
          coordinatorSecret: secret,
        }),
      }),
    });
    try {
      const unauthorized = await fetch(`${runnerA.baseUrl}/model/control/quota/health`, {
        headers: { authorization: "Bearer wrong" },
      });
      expect(unauthorized.status).toBe(401);
      const authorized = await fetch(`${runnerA.baseUrl}/model/control/quota/health`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(authorized.status).toBe(200);

      const first = fetch(
        `${runnerA.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      await waitUntil(() => mockA.captured.length === 1, 2000, "first upstream request");

      const started = Date.now();
      const second = await fetch(
        `${runnerB.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      const elapsed = Date.now() - started;
      const firstResponse = await first;
      expect(firstResponse.status).toBe(200);
      expect(second.status).toBe(200);
      expect(elapsed).toBeGreaterThanOrEqual(250);
      await runnerB.waitForLog(
        (entry) => entry.msg === "quota granted" && entry.remote === true,
        "remote grant",
      );
    } finally {
      await runnerB.close();
      await runnerA.close();
      await mockB.close();
      await mockA.close();
    }
  }, 20000);
});

describe("aggregator model TPM limits", () => {
  it("waits for a model TPM rule and settles actual usage even when group quota is disabled", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(300);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runtime = runtimeConfig({
      port,
      targetPort: mock.port,
      quota: quotaConfig({ enabled: false, maxWaitMs: 50, groups: [] }),
    });
    delete runtime.routes[0]!.quotaGroupId;
    Object.assign(runtime, {
      modelLimits: [
        {
          key: "model:ark-main:ep-test",
          models: ["ep-test", "ark-main/ep-test"],
          tokensPerMinute: 100,
        },
      ],
      coordination: { fallbackLocal: true, tpmWaitMs: 2000 },
    });
    const runner = await startRunner({ runtime });
    try {
      const first = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ark-main/ep-test", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 1, 2000, "first upstream request");
      await runner.waitForLog(
        (entry) => entry.msg === "quota granted" && entry.groupId === "model:ark-main:ep-test",
        "first model grant",
      );

      const started = Date.now();
      const second = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      const elapsed = Date.now() - started;
      const firstResponse = await first;
      expect(firstResponse.status).toBe(200);
      expect(second.status).toBe(200);
      expect(elapsed).toBeGreaterThanOrEqual(200);
      await runner.waitForLog(
        (entry) =>
          entry.msg === "quota granted" &&
          entry.groupId === "model:ark-main:ep-test" &&
          Number(entry.waitedMs) > 0,
        "second model grant after settle",
      );
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);
});

describe("aggregator model TPM coordination", () => {
  it("uses the configured coordination service and honors local fallback", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const coordinatorPort = await freePort();
    const secret = "model-coordination-secret";
    const coordinatorRuntime = runtimeConfig({
      port: coordinatorPort,
      targetPort: mock.port,
      quota: quotaConfig({ enabled: false, groups: [] }),
    });
    delete coordinatorRuntime.routes[0]!.quotaGroupId;
    Object.assign(coordinatorRuntime, {
      coordination: {
        enabled: true,
        secret,
        fallbackLocal: true,
        tpmWaitMs: 1000,
      },
    });
    const coordinatorRunner = await startRunner({ runtime: coordinatorRuntime });
    const remotePort = await freePort();
    const remoteRuntime = runtimeConfig({
      port: remotePort,
      targetPort: mock.port,
      quota: quotaConfig({ enabled: false, groups: [] }),
    });
    delete remoteRuntime.routes[0]!.quotaGroupId;
    Object.assign(remoteRuntime, {
      modelLimits: [{ key: "model:ark-main:ep-test", models: ["ep-test"], tokensPerMinute: 100 }],
      coordination: {
        url: `http://127.0.0.1:${coordinatorPort}`,
        clientSecret: secret,
        fallbackLocal: false,
        tpmWaitMs: 1000,
      },
    });
    const remoteRunner = await startRunner({ runtime: remoteRuntime });
    try {
      const response = await fetch(
        `${remoteRunner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(response.status).toBe(200);
      await remoteRunner.waitForLog(
        (entry) =>
          entry.msg === "quota granted" &&
          entry.groupId === "model:ark-main:ep-test" &&
          entry.remote === true,
        "remote model grant",
      );
    } finally {
      await remoteRunner.close();
      await coordinatorRunner.close();
      await mock.close();
    }

    const fallbackMock = await startMockUpstream(async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const unavailablePort = await freePort();
    const fallbackRuntime = runtimeConfig({
      port: await freePort(),
      targetPort: fallbackMock.port,
      quota: quotaConfig({ enabled: false, groups: [] }),
    });
    delete fallbackRuntime.routes[0]!.quotaGroupId;
    Object.assign(fallbackRuntime, {
      modelLimits: [{ key: "model:ark-main:ep-test", models: ["ep-test"], tokensPerMinute: 100 }],
      coordination: {
        url: `http://127.0.0.1:${unavailablePort}`,
        clientSecret: secret,
        fallbackLocal: false,
        tpmWaitMs: 100,
      },
    });
    const deniedRunner = await startRunner({ runtime: fallbackRuntime });
    try {
      const denied = await fetch(
        `${deniedRunner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-test", input: "hi" }),
      );
      expect(denied.status).toBe(429);
      expect(fallbackMock.captured).toHaveLength(0);
    } finally {
      await deniedRunner.close();
      await fallbackMock.close();
    }
  }, 20000);

  it("derives model-level buckets and shares them across aliases of one upstream model", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          auth: { type: "bearer", secret: "upstream-key" },
          modelQuotas: { "ep-one": 100 },
        },
      ],
      routes: [
        {
          id: "team-main",
          name: "team main",
          enabled: true,
          match: "exact",
          pattern: "team/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
        },
        {
          id: "other-main",
          name: "other main",
          enabled: true,
          match: "exact",
          pattern: "other/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
        },
        {
          id: "fallback",
          name: "fallback",
          enabled: true,
          match: "exact",
          pattern: "ep-two",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-two",
          quotaTpm: 50,
        },
      ],
      defaultTargetId: "mock",
      quota: quotaConfig({ groups: [] }),
    };
    const runner = await startRunner({ runtime });
    try {
      for (const model of ["team/main", "other/main", "ep-two"]) {
        const response = await fetch(
          `${runner.baseUrl}/v1/responses`,
          POST_JSON({ model, input: "hi" }),
        );
        expect(response.status).toBe(200);
      }
      let grants: Array<Record<string, unknown>> = [];
      for (let attempt = 0; attempt < 100; attempt++) {
        grants = runner.entries().filter((entry) => entry.msg === "quota granted");
        if (grants.length === 3) break;
        await sleep(20);
      }
      expect(grants).toHaveLength(3);
      const byRoute = new Map(grants.map((entry) => [entry.routeId, entry]));
      expect(byRoute.get("team-main")?.source).toBe("target-model");
      expect(byRoute.get("team-main")?.limitTokens).toBe(100);
      expect(byRoute.get("team-main")?.groupId).toBe(byRoute.get("other-main")?.groupId);
      expect(byRoute.get("fallback")?.groupId).not.toBe(byRoute.get("team-main")?.groupId);
      expect(byRoute.get("fallback")?.limitTokens).toBe(50);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 20000);

  it("does not throttle when quota or concurrency control is enabled without model limits", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(250);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runtime = runtimeConfig({
      port,
      targetPort: mock.port,
      quota: quotaConfig({
        enabled: true,
        concurrencyEnabled: true,
        maxWaitMs: 50,
        groups: [],
      }),
    });
    delete runtime.routes[0]!.quotaGroupId;
    const runner = await startRunner({ runtime });
    try {
      const started = Date.now();
      const responses = await Promise.all([
        fetch(`${runner.baseUrl}/v1/responses`, POST_JSON({ model: "ep-unlimited", input: "hi" })),
        fetch(`${runner.baseUrl}/v1/responses`, POST_JSON({ model: "ep-unlimited", input: "hi" })),
      ]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      expect(Date.now() - started).toBeLessThan(450);
      await sleep(50);
      const entries = runner.entries();
      expect(entries.some((entry) => entry.msg === "quota granted")).toBe(false);
      expect(entries.some((entry) => entry.msg === "concurrency granted")).toBe(false);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);
});

describe("aggregator model task concurrency", () => {
  it("enforces target+model concurrency, shares aliases and isolates targets", async () => {
    let active = 0;
    let maxActive = 0;
    const mock = await startMockUpstream(async (_req, res) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(300);
      active -= 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          auth: { type: "bearer", secret: "upstream-key" },
          modelConcurrency: { "ep-one": 1, "ep-two": 1 },
        },
        {
          id: "mock-b",
          name: "Mock B",
          baseUrl: `http://127.0.0.1:${mock.port}/v1b`,
          auth: { type: "bearer", secret: "upstream-key" },
          modelConcurrency: { "ep-one": 1 },
        },
      ],
      routes: [
        {
          id: "team-main",
          name: "team main",
          enabled: true,
          match: "exact",
          pattern: "team/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
        },
        {
          id: "other-main",
          name: "other main",
          enabled: true,
          match: "exact",
          pattern: "other/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
        },
        {
          id: "other-target",
          name: "other target",
          enabled: true,
          match: "exact",
          pattern: "other/target",
          priority: 100,
          targetId: "mock-b",
          modelOverride: "ep-one",
        },
        {
          id: "fallback",
          name: "fallback",
          enabled: true,
          match: "exact",
          pattern: "ep-two",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-two",
        },
      ],
      defaultTargetId: "mock",
      quota: quotaConfig({ enabled: false, concurrencyEnabled: true, groups: [] }),
    };
    const runner = await startRunner({ runtime });
    try {
      const first = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "team/main", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 1, 2000, "first upstream request");
      const second = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "other/main", input: "hi" }),
      );
      await sleep(100);
      expect(mock.captured).toHaveLength(1);
      expect(active).toBe(1);
      const third = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "other/target", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 2, 2000, "other target request");
      expect(active).toBe(2);
      const fourth = fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-two", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 3, 2000, "other model request");
      expect(active).toBe(3);
      const responses = await Promise.all([first, second, third, fourth]);
      expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
      expect(maxActive).toBe(3);
      const grants = runner.entries().filter((entry) => entry.msg === "concurrency granted");
      expect(grants).toHaveLength(4);
      const byRoute = new Map(grants.map((entry) => [String(entry.routeId), entry]));
      expect(byRoute.get("team-main")?.key).toBe(byRoute.get("other-main")?.key);
      expect(byRoute.get("team-main")?.key).not.toBe(byRoute.get("other-target")?.key);
      expect(byRoute.get("team-main")?.key).not.toBe(byRoute.get("fallback")?.key);
      expect(Number(byRoute.get("other-main")?.waitedMs)).toBeGreaterThan(0);
      expect(Number(byRoute.get("other-target")?.waitedMs)).toBeLessThan(100);
      expect(Number(byRoute.get("fallback")?.waitedMs)).toBeLessThan(100);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 20000);

  it("releases the concurrency lock when the client disconnects after the request body ends", async () => {
    let calls = 0;
    const closed = new Set<number>();
    const mock = await startMockUpstream(async (_req, res) => {
      calls += 1;
      if (calls === 1) {
        trackResponseClose(res, closed, 1);
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          auth: { type: "bearer", secret: "upstream-key" },
          modelConcurrency: { "ep-one": 1 },
        },
      ],
      routes: [
        {
          id: "team-main",
          name: "team main",
          enabled: true,
          match: "exact",
          pattern: "team/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
        },
      ],
      defaultTargetId: "mock",
      coordination: { lockWaitMs: 600 },
      quota: quotaConfig({ enabled: false, concurrencyEnabled: true, groups: [] }),
    };
    const runner = await startRunner({ runtime });
    try {
      const controller = new AbortController();
      const first = fetch(`${runner.baseUrl}/v1/responses`, {
        ...POST_JSON({ model: "team/main", input: "hi" }),
        signal: controller.signal,
      });
      await waitUntil(() => mock.captured.length === 1, 2000, "first upstream request");
      await runner.waitForLog((entry) => entry.msg === "concurrency granted", "concurrency grant");
      controller.abort();
      await expect(first).rejects.toThrow();
      await runner.waitForLog(
        (entry) => entry.msg === "concurrency release" && entry.reason === "client_closed",
        "client close release",
      );
      await waitUntil(() => closed.has(1), 2000, "upstream connection closed");

      const second = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "team/main", input: "hi" }),
      );
      expect(second.status).toBe(200);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("times out an idle upstream response, releases the lock, and keeps active streams alive", async () => {
    let calls = 0;
    const closed = new Set<number>();
    const mock = await startMockUpstream(async (_req, res) => {
      calls += 1;
      if (calls === 1) {
        trackResponseClose(res, closed, 1);
        return;
      }
      if (calls === 2) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (let index = 0; index < 4; index += 1) {
          await sleep(100);
          res.write(`data: chunk-${index}\n\n`);
        }
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const port = await freePort();
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          auth: { type: "bearer", secret: "upstream-key" },
          modelConcurrency: { "ep-one": 1 },
        },
      ],
      routes: [
        {
          id: "team-main",
          name: "team main",
          enabled: true,
          match: "exact",
          pattern: "team/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
        },
      ],
      defaultTargetId: "mock",
      coordination: { lockWaitMs: 600 },
      quota: quotaConfig({ enabled: false, concurrencyEnabled: true, groups: [] }),
    };
    const runner = await startRunner({
      runtime,
      env: { AGGREGATOR_UPSTREAM_IDLE_TIMEOUT_MS: "250" },
    });
    try {
      const stalled = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "team/main", input: "hi" }),
      );
      expect(stalled.status).toBe(502);
      await runner.waitForLog((entry) => entry.msg === "upstream idle timeout", "idle timeout");
      await runner.waitForLog(
        (entry) => entry.msg === "concurrency release" && entry.reason === "upstream_request_error",
        "idle timeout release",
      );
      await waitUntil(() => closed.has(1), 2000, "stalled upstream closed");

      const streamed = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "team/main", input: "hi" }),
      );
      expect(streamed.status).toBe(200);
      expect(await streamed.text()).toContain("chunk-3");

      const third = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "team/main", input: "hi" }),
      );
      expect(third.status).toBe(200);
      expect(
        runner.entries().filter((entry) => entry.msg === "upstream idle timeout"),
      ).toHaveLength(1);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 15000);

  it("uses route fallback concurrency and remote coordination locks", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(250);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const coordinatorPort = await freePort();
    const secret = "model-coordination-secret";
    const coordinatorRuntime = runtimeConfig({
      port: coordinatorPort,
      targetPort: mock.port,
      quota: quotaConfig({ enabled: false, concurrencyEnabled: true, groups: [] }),
    });
    delete coordinatorRuntime.routes[0]!.quotaGroupId;
    Object.assign(coordinatorRuntime, {
      coordination: {
        enabled: true,
        secret,
        fallbackLocal: true,
        tpmWaitMs: 1000,
        lockWaitMs: 2000,
      },
    });
    const coordinatorRunner = await startRunner({ runtime: coordinatorRuntime });
    const remotePort = await freePort();
    const remoteRuntime = {
      ...runtimeConfig({
        port: remotePort,
        targetPort: mock.port,
        quota: quotaConfig({ enabled: false, concurrencyEnabled: true, groups: [] }),
      }),
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          auth: { type: "bearer", secret: "upstream-key" },
        },
      ],
      routes: [
        {
          id: "remote-team",
          name: "remote team",
          enabled: true,
          match: "exact",
          pattern: "team/main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
          quotaMaxConcurrency: 1,
        },
        {
          id: "remote-other",
          name: "remote other",
          enabled: true,
          match: "exact",
          pattern: "other/alias",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-one",
          quotaMaxConcurrency: 1,
        },
      ],
      coordination: {
        url: `http://127.0.0.1:${coordinatorPort}`,
        clientSecret: secret,
        fallbackLocal: false,
        tpmWaitMs: 1000,
        lockWaitMs: 2000,
      },
    };
    const remoteRunner = await startRunner({ runtime: remoteRuntime });
    try {
      const first = fetch(
        `${remoteRunner.baseUrl}/v1/responses`,
        POST_JSON({ model: "team/main", input: "hi" }),
      );
      await waitUntil(() => mock.captured.length === 1, 2000, "first remote lock request");
      const started = Date.now();
      const second = await fetch(
        `${remoteRunner.baseUrl}/v1/responses`,
        POST_JSON({ model: "other/alias", input: "hi" }),
      );
      expect(second.status).toBe(200);
      expect(Date.now() - started).toBeGreaterThanOrEqual(150);
      expect((await first).status).toBe(200);
      const grants = remoteRunner.entries().filter((entry) => entry.msg === "concurrency granted");
      expect(grants).toHaveLength(2);
      expect(grants[0]?.key).toBe(grants[1]?.key);
      expect(grants.every((entry) => entry.remote === true)).toBe(true);
      expect(Number(grants[1]?.waitedMs)).toBeGreaterThan(0);
    } finally {
      await remoteRunner.close();
      await coordinatorRunner.close();
      await mock.close();
    }
  }, 20000);

  it("hands model concurrency to clients: no request-level lock, and publishes model grants", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      await sleep(200);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(10));
    });
    const secret = "coordination-secret";
    const runtime = {
      ...runtimeConfig({
        port: await freePort(),
        targetPort: mock.port,
        quota: quotaConfig({
          enabled: false,
          concurrencyEnabled: true,
          concurrencyOwner: "client",
          groups: [],
        }),
      }),
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          auth: { type: "bearer", secret: "upstream-key" },
          modelConcurrency: { "ep-ledger": 1 },
        },
      ],
      routes: [
        {
          id: "ledger",
          name: "ledger alias",
          enabled: true,
          match: "exact",
          pattern: "ledger-main",
          priority: 100,
          targetId: "mock",
          modelOverride: "ep-ledger",
        },
      ],
      coordination: {
        enabled: true,
        secret,
        fallbackLocal: true,
        lockWaitMs: 1000,
        tpmWaitMs: 1000,
      },
    };
    const runner = await startRunner({ runtime });
    try {
      const started = Date.now();
      const responses = await Promise.all([
        fetch(`${runner.baseUrl}/v1/responses`, POST_JSON({ model: "ledger-main", input: "hi" })),
        fetch(`${runner.baseUrl}/v1/responses`, POST_JSON({ model: "ledger-main", input: "hi" })),
      ]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      // Both requests run concurrently: the proxy no longer serializes them.
      expect(Date.now() - started).toBeLessThan(380);
      expect(mock.captured).toHaveLength(2);
      expect(runner.entries().filter((entry) => entry.msg === "concurrency granted")).toHaveLength(
        0,
      );

      const response = await fetch(`${runner.baseUrl}/model/control/concurrency`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        models: Array<{ key: string; limit: number; models: string[] }>;
      };
      expect(payload.models).toEqual([
        {
          key: "turn:model:ep-ledger",
          limit: 1,
          models: expect.arrayContaining(["ep-ledger", "ledger-main"]),
        },
      ]);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 20000);

  it("derives dynamic client concurrency grants from TPM tiers, clamps to static limits and downgrades immediately on a spike", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(120));
    });
    const port = await freePort();
    const secret = "coordination-secret";
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          wireApis: ["responses"],
          auth: { type: "bearer", secret: "upstream-key" },
          modelQuotas: { "ep-dyn": 100 },
          modelConcurrency: { "ep-dyn": 3 },
          modelDynamicConcurrency: {
            "ep-dyn": {
              enabled: true,
              updateIntervalMs: 600_000,
              windowMs: 600_000,
              percentile: 90,
              tiers: [
                { usageRatePercent: 10, concurrency: 5 },
                { usageRatePercent: 30, concurrency: 2 },
                { usageRatePercent: 100, concurrency: 1 },
              ],
            },
          },
        },
      ],
      routes: [
        {
          id: "r1",
          name: "all",
          enabled: true,
          match: "wildcard",
          pattern: "*",
          priority: 100,
          targetId: "mock",
        },
      ],
      defaultTargetId: "mock",
      quota: {
        enabled: true,
        concurrencyEnabled: true,
        concurrencyOwner: "client",
        maxWaitMs: 2000,
        safetyRatio: 1,
        outputReserveTokens: 10,
        groups: [],
      },
      coordination: {
        enabled: true,
        secret,
        fallbackLocal: true,
        lockWaitMs: 1000,
        tpmWaitMs: 1000,
      },
    };
    const runner = await startRunner({ runtime, env: { AGGREGATOR_USAGE_BUCKET_MS: "50" } });
    try {
      const readGrants = async () => {
        const response = await fetch(`${runner.baseUrl}/model/control/concurrency`, {
          headers: { authorization: `Bearer ${secret}` },
        });
        expect(response.status).toBe(200);
        return (await response.json()) as {
          models: Array<{ key: string; limit: number; models: string[] }>;
        };
      };
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-dyn", limit: 3, models: ["ep-dyn"] },
      ]);

      const response = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-dyn", input: "hi" }),
      );
      expect(response.status).toBe(200);
      await response.text();
      await runner.waitForLog(
        (entry) =>
          entry.msg === "dynamic concurrency downgrade" &&
          entry.key === "turn:model:ep-dyn" &&
          entry.limit === 1,
        "dynamic concurrency downgrade",
      );
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-dyn", limit: 1, models: ["ep-dyn"] },
      ]);

      const lockPayload = JSON.stringify({
        key: "turn:model:ep-dyn",
        limit: 5,
        ttlMs: 5000,
        timeoutMs: 150,
      });
      const first = await fetch(`${runner.baseUrl}/model/control/locks/acquire`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: lockPayload,
      });
      const firstBody = (await first.json()) as { status: string; token?: string };
      expect(firstBody.status).toBe("granted");
      const second = await fetch(`${runner.baseUrl}/model/control/locks/acquire`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: lockPayload,
      });
      expect(((await second.json()) as { status: string }).status).toBe("timeout");
      if (firstBody.token) {
        await fetch(`${runner.baseUrl}/model/control/locks/release`, {
          method: "POST",
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          body: JSON.stringify({ key: "turn:model:ep-dyn", token: firstBody.token }),
        });
      }
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 20000);

  it("recalculates the dynamic tier from the p90 of per-minute usage samples on schedule", async () => {
    let count = 0;
    const mock = await startMockUpstream(async (_req, res) => {
      count += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(count <= 9 ? 50 : 500));
    });
    const port = await freePort();
    const secret = "coordination-secret";
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          wireApis: ["responses"],
          auth: { type: "bearer", secret: "upstream-key" },
          modelQuotas: { "ep-p90": 1000 },
          modelDynamicConcurrency: {
            "ep-p90": {
              enabled: true,
              updateIntervalMs: 1000,
              windowMs: 60_000,
              percentile: 90,
              tiers: [
                { usageRatePercent: 10, concurrency: 5 },
                { usageRatePercent: 20, concurrency: 3 },
                { usageRatePercent: 30, concurrency: 2 },
                { usageRatePercent: 100, concurrency: 1 },
              ],
            },
          },
        },
      ],
      routes: [
        {
          id: "r1",
          name: "all",
          enabled: true,
          match: "wildcard",
          pattern: "*",
          priority: 100,
          targetId: "mock",
        },
      ],
      defaultTargetId: "mock",
      quota: {
        enabled: true,
        concurrencyEnabled: true,
        concurrencyOwner: "client",
        maxWaitMs: 2000,
        safetyRatio: 1,
        outputReserveTokens: 10,
        groups: [],
      },
      coordination: {
        enabled: true,
        secret,
        fallbackLocal: true,
        lockWaitMs: 1000,
        tpmWaitMs: 1000,
      },
    };
    const runner = await startRunner({
      runtime,
      env: {
        AGGREGATOR_USAGE_BUCKET_MS: "100",
        AGGREGATOR_USAGE_RECENT_WINDOW_MS: "50",
        AGGREGATOR_QUOTA_WINDOW_MS: "100",
      },
    });
    try {
      const readGrants = async () => {
        const response = await fetch(`${runner.baseUrl}/model/control/concurrency`, {
          headers: { authorization: `Bearer ${secret}` },
        });
        expect(response.status).toBe(200);
        return (await response.json()) as {
          models: Array<{ key: string; limit: number; models: string[] }>;
        };
      };
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-p90", limit: 5, models: ["ep-p90"] },
      ]);
      for (let index = 0; index < 10; index += 1) {
        const response = await fetch(
          `${runner.baseUrl}/v1/responses`,
          POST_JSON({ model: "ep-p90", input: "hi" }),
        );
        expect(response.status).toBe(200);
        await response.text();
        if (index < 9) await sleep(120);
      }
      await runner.waitForLog(
        (entry) =>
          entry.msg === "dynamic concurrency downgrade" &&
          entry.key === "turn:model:ep-p90" &&
          entry.limit === 1,
        "spike downgrade",
      );
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-p90", limit: 1, models: ["ep-p90"] },
      ]);
      await sleep(1200);
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-p90", limit: 5, models: ["ep-p90"] },
      ]);
      const scheduleUpdate = await runner.waitForLog(
        (entry) =>
          entry.msg === "dynamic concurrency update" &&
          entry.source === "schedule" &&
          entry.key === "turn:model:ep-p90" &&
          entry.previous === 1 &&
          entry.limit === 5,
        "scheduled p90 update",
      );
      expect(Number(scheduleUpdate.usageRatePercent)).toBeLessThanOrEqual(10);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 20000);

  it("applies dynamic concurrency only to the model that enables it", async () => {
    const mock = await startMockUpstream(async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(responsesSse(120));
    });
    const port = await freePort();
    const secret = "coordination-secret";
    const runtime = {
      host: "127.0.0.1",
      port,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "mock",
          name: "Mock Ark",
          baseUrl: `http://127.0.0.1:${mock.port}/v1`,
          wireApis: ["responses"],
          auth: { type: "bearer", secret: "upstream-key" },
          modelQuotas: { "ep-a": 100, "ep-b": 100 },
          modelConcurrency: { "ep-a": 3, "ep-b": 2 },
          modelDynamicConcurrency: {
            "ep-a": {
              enabled: true,
              updateIntervalMs: 600_000,
              windowMs: 600_000,
              percentile: 90,
              tiers: [
                { usageRatePercent: 10, concurrency: 5 },
                { usageRatePercent: 100, concurrency: 1 },
              ],
            },
          },
        },
      ],
      routes: [
        {
          id: "r1",
          name: "all",
          enabled: true,
          match: "wildcard",
          pattern: "*",
          priority: 100,
          targetId: "mock",
        },
      ],
      defaultTargetId: "mock",
      quota: {
        enabled: true,
        concurrencyEnabled: true,
        concurrencyOwner: "client",
        maxWaitMs: 2000,
        safetyRatio: 1,
        outputReserveTokens: 10,
        groups: [],
      },
      coordination: {
        enabled: true,
        secret,
        fallbackLocal: true,
        lockWaitMs: 1000,
        tpmWaitMs: 1000,
      },
    };
    const runner = await startRunner({ runtime, env: { AGGREGATOR_USAGE_BUCKET_MS: "50" } });
    try {
      const readGrants = async () => {
        const response = await fetch(`${runner.baseUrl}/model/control/concurrency`, {
          headers: { authorization: `Bearer ${secret}` },
        });
        expect(response.status).toBe(200);
        return (await response.json()) as {
          models: Array<{ key: string; limit: number; models: string[] }>;
        };
      };
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-a", limit: 3, models: ["ep-a"] },
        { key: "turn:model:ep-b", limit: 2, models: ["ep-b"] },
      ]);
      const response = await fetch(
        `${runner.baseUrl}/v1/responses`,
        POST_JSON({ model: "ep-a", input: "hi" }),
      );
      expect(response.status).toBe(200);
      await response.text();
      await runner.waitForLog(
        (entry) =>
          entry.msg === "dynamic concurrency downgrade" &&
          entry.key === "turn:model:ep-a" &&
          entry.limit === 1,
        "dynamic concurrency downgrade for ep-a",
      );
      expect((await readGrants()).models).toEqual([
        { key: "turn:model:ep-a", limit: 1, models: ["ep-a"] },
        { key: "turn:model:ep-b", limit: 2, models: ["ep-b"] },
      ]);
    } finally {
      await runner.close();
      await mock.close();
    }
  }, 20000);
});
