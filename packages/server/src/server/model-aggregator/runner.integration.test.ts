import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function writeDelayedSse(res: ServerResponse): void {
  res.write("data: one\n\n");
  setTimeout(() => {
    res.write("data: two\n\n");
    res.end();
  }, 20);
}

async function startMockUpstream(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
) {
  const captured: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      captured.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("aggregator runner (end-to-end)", () => {
  let ferry: Awaited<ReturnType<typeof startMockUpstream>>;
  let ark: Awaited<ReturnType<typeof startMockUpstream>>;
  let runnerPort: number;
  let dir: string;
  let child: ReturnType<typeof spawn>;
  let baseUrl: string;

  beforeAll(async () => {
    ferry = await startMockUpstream((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "ferry-only" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, via: "ferry" }));
    });
    ark = await startMockUpstream((req, res) => {
      if (req.url === "/custom/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "ep-abc", name: "Mapped Ark Model", context_window: 128000 }],
          }),
        );
        return;
      }
      if (req.url === "/api/v3/responses" && req.headers.accept?.includes("text/event-stream")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        writeDelayedSse(res);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, via: "ark" }));
    });
    runnerPort = await freePort();
    dir = await mkdtemp(path.join(tmpdir(), "agg-runner-"));
    const runtime = {
      host: "127.0.0.1",
      port: runnerPort,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "ferry",
          name: "Ferry",
          baseUrl: `http://127.0.0.1:${ferry.port}/v1`,
          auth: { type: "bearer", secret: "ferry-token" },
        },
        {
          id: "ark",
          name: "Ark",
          baseUrl: `http://127.0.0.1:${ark.port}/api/v3`,
          auth: { type: "bearer", secret: "ark-secret" },
        },
        {
          id: "envark",
          name: "Env Ark",
          baseUrl: `http://127.0.0.1:${ark.port}/api/v3`,
          auth: { type: "bearer", envKey: "TEST_AGG_KEY" },
        },
        {
          id: "mapped",
          name: "Mapped",
          baseUrl: `http://127.0.0.1:${ark.port}/api/v3`,
          auth: { type: "bearer", secret: "ark-secret" },
          modelsUrl: `http://127.0.0.1:${ark.port}/custom/models`,
          models: ["static-only", "ep-abc"],
          modelMapping: { prefix: "team/", renames: { "ep-abc": "renamed" } },
        },
        {
          id: "duplicate",
          name: "Duplicate",
          baseUrl: `http://127.0.0.1:${ark.port}/api/v3`,
          auth: { type: "bearer", secret: "ark-secret" },
          models: ["team/renamed"],
        },
        {
          id: "disabled",
          name: "Disabled",
          baseUrl: `http://127.0.0.1:${ark.port}/api/v3`,
          auth: { type: "bearer", secret: "ark-secret" },
          models: ["disabled-model"],
          match: { enabled: false, match: "prefix", pattern: "disabled-", priority: 50 },
        },
      ],
      routes: [
        {
          id: "r1",
          name: "ferry",
          enabled: true,
          match: "prefix",
          pattern: "ferry-",
          priority: 100,
          targetId: "ferry",
        },
        {
          id: "r2",
          name: "ark",
          enabled: true,
          match: "prefix",
          pattern: "ep-",
          priority: 90,
          targetId: "ark",
        },
        {
          id: "r3",
          name: "alias",
          enabled: true,
          match: "exact",
          pattern: "ark/flash",
          priority: 80,
          targetId: "ark",
          modelOverride: "ep-real",
        },
        {
          id: "r4",
          name: "env",
          enabled: true,
          match: "prefix",
          pattern: "env-",
          priority: 95,
          targetId: "envark",
        },
        {
          id: "r5",
          name: "mapped-renamed",
          enabled: true,
          match: "exact",
          pattern: "team/renamed",
          priority: 120,
          targetId: "mapped",
        },
        {
          id: "r6",
          name: "mapped-static",
          enabled: true,
          match: "exact",
          pattern: "team/static-only",
          priority: 119,
          targetId: "mapped",
        },
      ],
    };
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify(runtime), { mode: 0o600 });

    child = spawn(process.execPath, [RUNNER], {
      env: {
        ...process.env,
        AGGREGATOR_RUNTIME: path.join(dir, "runtime.json"),
        AGGREGATOR_PORT: String(runnerPort),
        TEST_AGG_KEY: "env-secret",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", () => {});

    baseUrl = `http://127.0.0.1:${runnerPort}`;
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        const res = await fetch(`${baseUrl}/healthz`);
        if (res.ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error("runner did not become healthy");
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await once(child!, "exit").catch(() => {});
    await Promise.all([ferry?.close(), ark?.close()]);
    await rm(dir, { recursive: true, force: true });
  });

  it("healthz reports ok with runner identity", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      service: "paseo-model-aggregator",
      runtimePath: path.join(dir, "runtime.json"),
    });
    expect(body.runnerHash).toBe(
      createHash("sha256")
        .update(await readFile(RUNNER))
        .digest("hex"),
    );
  });

  it("routes ferry prefix to the ferry base path with target auth and unchanged body", async () => {
    const body = JSON.stringify({ model: "ferry-x", input: "hi" });
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(res.status).toBe(200);
    expect(ferry.captured).toHaveLength(1);
    const captured = ferry.captured[0]!;
    expect(captured.url).toBe("/v1/responses");
    expect(captured.headers.authorization).toBe("Bearer ferry-token");
    expect(captured.body).toBe(body); // no rewrite -> byte-identical
  });

  it("keeps the caller credential ahead of the target credential", async () => {
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer client-token" },
      body: JSON.stringify({ model: "ferry-x", input: "hi" }),
    });
    expect(res.status).toBe(200);
    expect(ferry.captured.at(-1)!.headers.authorization).toBe("Bearer client-token");
  });

  it("ignores the synthetic placeholder credential sent by generated agent configs", async () => {
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer aggregator" },
      body: JSON.stringify({ model: "ferry-x" }),
    });
    expect(res.status).toBe(200);
    expect(ferry.captured.at(-1)!.headers.authorization).toBe("Bearer ferry-token");
  });

  it("resolves target credentials from an envKey when the caller passes none", async () => {
    await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "env-model" }),
    });
    expect(ark.captured.at(-1)!.headers.authorization).toBe("Bearer env-secret");
    await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer caller-key" },
      body: JSON.stringify({ model: "env-model" }),
    });
    expect(ark.captured.at(-1)!.headers.authorization).toBe("Bearer caller-key");
  });

  it("maps prefixed and renamed model ids back to the upstream model", async () => {
    await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "team/renamed" }),
    });
    const captured = ark.captured.at(-1)!;
    expect(JSON.parse(captured.body).model).toBe("ep-abc");
    expect(captured.headers.authorization).toBe("Bearer ark-secret");
  });

  it("maps ep- model to ark /api/v3/responses without /v1 doubling", async () => {
    await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "ep-abc" }),
    });
    const captured = ark.captured.at(-1)!;
    expect(captured.url).toBe("/api/v3/responses");
    expect(captured.headers.authorization).toBe("Bearer ark-secret");
    expect(JSON.parse(captured.body).model).toBe("ep-abc");
  });

  it("rewrites only the model field for an exact alias", async () => {
    await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "ark/flash", input: "keep" }),
    });
    const captured = ark.captured.at(-1)!;
    expect(JSON.parse(captured.body)).toEqual({ model: "ep-real", input: "keep" });
  });

  it("returns structured 400 for unknown models", async () => {
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "unknown-xyz" }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.type).toBe("aggregator_unknown_model");
  });

  it("streams SSE chunks through", async () => {
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ model: "ep-stream" }),
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("data: one");
    expect(text).toContain("data: two");
  });

  it("merges upstream model catalogs", async () => {
    const res = await fetch(`${baseUrl}/v1/models`);
    const json = await res.json();
    expect(json.data.map((m: { id?: string }) => m.id)).toContain("ferry-only");
    expect(json.data.map((m: { id?: string }) => m.id)).toContain("team/renamed");
    expect(json.data.map((m: { id?: string }) => m.id)).toContain("team/static-only");
    const mapped = json.data.find((m: { id?: string }) => m.id === "team/renamed");
    expect(mapped).toMatchObject({
      target_id: "mapped",
      upstream_id: "ep-abc",
      upstream_listed: true,
    });
    expect(json.data.find((m: { id?: string }) => m.id === "ferry-only")).toMatchObject({
      upstream_listed: true,
    });
    expect(
      json.data.find((m: { id?: string }) => m.id === "team/static-only")?.upstream_listed,
    ).toBeUndefined();
    expect(json.data.filter((m: { id?: string }) => m.id === "team/renamed")).toHaveLength(1);
    expect(json.conflicts).toEqual([{ model: "team/renamed", targetIds: ["mapped", "duplicate"] }]);
  });

  it("excludes disabled targets from model catalog and routing", async () => {
    const modelsRes = await fetch(`${baseUrl}/v1/models`);
    const modelsJson = await modelsRes.json();
    expect(modelsJson.data.map((m: { id?: string }) => m.id)).not.toContain("disabled-model");
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "disabled-model" }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { type: "aggregator_unknown_model" } });
  });
});

const FAKE_LITELLM_SOURCE = `#!/usr/bin/env node
import http from "node:http";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const configPath = args[args.indexOf("--config") + 1];
const port = Number(args[args.indexOf("--port") + 1]);
const capturePath = process.env.FAKE_LITELLM_CAPTURE;
const token = process.env.AGGREGATOR_CONVERSION_TOKEN;
const config = JSON.parse(readFileSync(configPath, "utf8"));
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/health/liveliness")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    writeFileSync(
      capturePath,
      JSON.stringify({
        url: req.url,
        auth: req.headers.authorization,
        xApiKey: req.headers["x-api-key"],
        body,
        config,
        token,
        pythonPath: process.env.PYTHONPATH,
        costMap: process.env.LITELLM_LOCAL_MODEL_COST_MAP,
      }),
    );
    if (req.headers.authorization !== "Bearer " + token) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "unauthorized" } }));
      return;
    }
    const pathname = new URL(req.url, "http://fake").pathname;
    if (pathname === "/v1/chat/completions") {
      if (body.stream === true) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          "data: " +
            JSON.stringify({
              id: "chat-stream-1",
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: { content: "litellm-chat-stream-ok" },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
            }) +
            "\\n\\n",
        );
        res.end("data: [DONE]\\n\\n");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chat-1",
          object: "chat.completion",
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "litellm-chat-ok" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
        }),
      );
      return;
    }
    if (pathname === "/v1/responses") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "resp-1",
          object: "response",
          status: "completed",
          model: body.model,
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "litellm-responses-ok" }],
            },
          ],
          usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
        }),
      );
      return;
    }
    if (pathname === "/v1/messages") {
      if (body.stream === true) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          "event: message_start\\ndata: " +
            JSON.stringify({
              type: "message_start",
              message: { id: "msg-stream-1", usage: { input_tokens: 4, output_tokens: 1 } },
            }) +
            "\\n\\n",
        );
        res.write(
          "event: content_block_delta\\ndata: " +
            JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "litellm-messages-stream-ok" },
            }) +
            "\\n\\n",
        );
        res.end(
          "event: message_stop\\ndata: " +
            JSON.stringify({ type: "message_stop" }) +
            "\\n\\n",
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg-1",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [{ type: "text", text: "litellm-messages-ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 2 },
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "unexpected " + req.url } }));
  });
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

describe("aggregator runner protocol conversion and embedded coordination", () => {
  let upstream: Awaited<ReturnType<typeof startMockUpstream>>;
  let runnerPort: number;
  let dir: string;
  let child: ReturnType<typeof spawn>;
  let baseUrl: string;
  let capturePath: string;
  let fakeInterpreter: string;
  let runtimeConfig: Record<string, unknown>;
  const coordinationSecret = "embedded-coordination-secret";
  const accessKey = "embedded-aggregator-access-key";

  async function readCapture() {
    return JSON.parse(await readFile(capturePath, "utf8")) as {
      url: string;
      auth: string;
      xApiKey: string;
      body: Record<string, unknown>;
      config: {
        model_list: Array<{
          model_name: string;
          litellm_params: Record<string, unknown>;
          model_info: Record<string, unknown>;
        }>;
      };
      token: string;
      pythonPath: string;
      costMap: string;
    };
  }

  beforeAll(async () => {
    upstream = await startMockUpstream((req, res, rawBody) => {
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chat-1",
            object: "chat.completion",
            model: body.model,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "chat-json-ok" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
          }),
        );
        return;
      }
      if (req.url === "/v1/responses") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "resp-1",
            object: "response",
            status: "completed",
            model: body.model,
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "responses-json-ok" }],
              },
            ],
            usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
          }),
        );
        return;
      }
      if (req.url === "/v1/messages") {
        if (body.stream === true) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(
            `event: message_start\ndata: ${JSON.stringify({
              type: "message_start",
              message: { id: "msg-stream-1", usage: { input_tokens: 4, output_tokens: 1 } },
            })}\n\n`,
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "messages-stream-ok" },
            })}\n\n`,
          );
          res.end(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
          return;
        }
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `unexpected ${req.url}` } }));
    });
    runnerPort = await freePort();
    dir = await mkdtemp(path.join(tmpdir(), "agg-convert-"));
    fakeInterpreter = path.join(dir, "fake-litellm.mjs");
    capturePath = path.join(dir, "fake-litellm-capture.json");
    await writeFile(fakeInterpreter, FAKE_LITELLM_SOURCE, { mode: 0o755 });
    await chmod(fakeInterpreter, 0o755);
    await mkdir(path.join(dir, "litellm-site", "litellm"), { recursive: true });
    runtimeConfig = {
      host: "127.0.0.1",
      port: runnerPort,
      accessKey,
      maxBodyBytes: 1024 * 1024,
      conversionRuntime: {
        interpreter: fakeInterpreter,
        litellm: path.join(dir, "litellm-site"),
        python: process.execPath,
        venv: path.join(dir, "venv"),
      },
      targets: [
        {
          id: "chat-target",
          name: "Chat Target",
          baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          wireApis: ["chat_completions"],
          models: ["chat-listed"],
          auth: { type: "bearer", secret: "shared-secret" },
        },
        {
          id: "messages-target",
          name: "Messages Target",
          baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          wireApis: ["messages"],
          models: ["msg-listed"],
          auth: { type: "none" },
        },
        {
          id: "default-wire",
          name: "Default Wire Target",
          baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          auth: { type: "none" },
        },
      ],
      routes: [
        {
          id: "r-chat",
          name: "chat",
          enabled: true,
          match: "prefix",
          pattern: "chat-",
          priority: 100,
          targetId: "chat-target",
        },
        {
          id: "r-default",
          name: "default",
          enabled: true,
          match: "prefix",
          pattern: "default-",
          priority: 90,
          targetId: "default-wire",
        },
        {
          id: "r-messages",
          name: "messages",
          enabled: true,
          match: "prefix",
          pattern: "msg-",
          priority: 100,
          targetId: "messages-target",
        },
      ],
      coordination: {
        enabled: true,
        secret: coordinationSecret,
        fallbackLocal: true,
        tpmWaitMs: 1000,
        lockWaitMs: 1000,
      },
    };
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify(runtimeConfig), { mode: 0o600 });
    child = spawn(process.execPath, [RUNNER], {
      env: {
        ...process.env,
        AGGREGATOR_RUNTIME: path.join(dir, "runtime.json"),
        AGGREGATOR_PORT: String(runnerPort),
        FAKE_LITELLM_CAPTURE: capturePath,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", () => {});
    baseUrl = `http://127.0.0.1:${runnerPort}`;
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        const res = await fetch(`${baseUrl}/healthz`);
        if (res.ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error("conversion runner did not become healthy");
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await once(child!, "exit").catch(() => {});
    await upstream?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("passes a supported Chat Completions request through unchanged", async () => {
    const body = JSON.stringify({
      model: "chat-model",
      messages: [{ role: "user", content: "hello" }],
      max_tokens: 50,
    });
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(json.choices[0]?.message.content).toBe("chat-json-ok");
    const captured = upstream.captured.at(-1)!;
    expect(captured.url).toBe("/v1/chat/completions");
    expect(captured.body).toBe(body);
  });

  it("delegates cross-protocol requests to the on-demand LiteLLM child on the same port", async () => {
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "chat-model", input: "hello", max_output_tokens: 50 }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      object: string;
      output: Array<{ type: string; content: Array<{ text: string }> }>;
      usage: { input_tokens: number; output_tokens: number };
    };
    expect(json.object).toBe("response");
    expect(json.output[0]?.content[0]?.text).toBe("litellm-responses-ok");
    expect(json.usage).toMatchObject({ input_tokens: 5, output_tokens: 2 });

    const capture = await readCapture();
    expect(capture.url).toBe("/v1/responses");
    expect(capture.auth).toBe(`Bearer ${capture.token}`);
    expect(capture.xApiKey).toBe(capture.token);
    expect(capture.body).toMatchObject({
      model: "chat-model",
      input: "hello",
      max_output_tokens: 50,
    });
    expect(capture.pythonPath).toBe(path.join(dir, "litellm-site"));
    expect(capture.costMap).toBe("True");
    const listed = capture.config.model_list.find((entry) => entry.model_name === "chat-listed");
    expect(listed).toMatchObject({
      litellm_params: {
        model: "openai/chat-listed",
        api_base: `http://127.0.0.1:${upstream.port}/v1`,
        api_key: expect.stringMatching(/^os\.environ\/AGGREGATOR_CONV_KEY_/),
        use_chat_completions_api: true,
      },
      model_info: { mode: "chat" },
    });
    const dynamic = capture.config.model_list.find((entry) => entry.model_name === "chat-model");
    expect(dynamic).toMatchObject({
      litellm_params: {
        model: "openai/chat-model",
        api_base: `http://127.0.0.1:${upstream.port}/v1`,
      },
      model_info: { mode: "chat" },
    });
    expect(JSON.stringify(capture.config)).not.toContain("shared-secret");
  });

  it("passes a supported Messages SSE stream through unchanged", async () => {
    const body = JSON.stringify({
      model: "msg-model",
      stream: true,
      messages: [{ role: "user", content: "hello" }],
    });
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("messages-stream-ok");
    expect(text).toContain("message_stop");
    expect(text).not.toContain("[DONE]");
    const captured = upstream.captured.at(-1)!;
    expect(captured.url).toBe("/v1/messages");
    expect(captured.body).toBe(body);
  });

  it("streams converted Chat SSE through LiteLLM and maps Anthropic providers for Messages targets", async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "msg-model",
        stream: true,
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("litellm-chat-stream-ok");
    expect(text).toContain("[DONE]");
    const capture = await readCapture();
    expect(capture.url).toBe("/v1/chat/completions");
    expect(capture.body).toMatchObject({ model: "msg-model", stream: true });
    const entry = capture.config.model_list.find((item) => item.model_name === "msg-model");
    expect(entry).toMatchObject({
      litellm_params: {
        model: "anthropic/msg-model",
        api_base: `http://127.0.0.1:${upstream.port}`,
      },
      model_info: { mode: "chat" },
    });
  });

  it("defaults a legacy target without wireApis/wireApi to Responses and configures LiteLLM responses mode", async () => {
    const body = JSON.stringify({ model: "default-model", input: "hello" });
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      output: Array<{ content: Array<{ text: string }> }>;
    };
    expect(json.output[0]?.content[0]?.text).toBe("responses-json-ok");
    const captured = upstream.captured.at(-1)!;
    expect(captured.url).toBe("/v1/responses");
    expect(captured.body).toBe(body);

    const converted = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "default-model",
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    expect(converted.status).toBe(200);
    const convertedJson = (await converted.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(convertedJson.choices[0]?.message.content).toBe("litellm-chat-ok");
    const capture = await readCapture();
    expect(capture.url).toBe("/v1/chat/completions");
    const entry = capture.config.model_list.find((item) => item.model_name === "default-model");
    expect(entry).toMatchObject({
      litellm_params: {
        model: "openai/default-model",
        api_base: `http://127.0.0.1:${upstream.port}/v1`,
      },
      model_info: { mode: "responses" },
    });
  });

  it("returns a clear error when Python/venv/LiteLLM is not installed", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const missingConfig = {
      ...runtimeConfig,
      conversionRuntime: {
        interpreter: path.join(dir, "missing-python"),
        litellm: path.join(dir, "missing-site"),
        python: path.join(dir, "missing-python"),
        venv: path.join(dir, "missing-venv"),
      },
    };
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify(missingConfig), { mode: 0o600 });
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "chat-model", input: "hello" }),
    });
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { type: string; message: string } };
    expect(json.error.type).toBe("aggregator_conversion_unavailable");
    expect(json.error.message).toContain("Python");
  });

  it("surfaces conversion runtime stderr when the child exits before becoming healthy", async () => {
    const failingInterpreter = path.join(dir, "fake-litellm-fail.mjs");
    await writeFile(
      failingInterpreter,
      '#!/usr/bin/env node\nprocess.stderr.write("FAKE_LITELLM_BOOT_FAILURE_MARKER\\n");\nprocess.exit(1);\n',
      { mode: 0o755 },
    );
    await chmod(failingInterpreter, 0o755);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const failingConfig = {
      ...runtimeConfig,
      conversionRuntime: {
        interpreter: failingInterpreter,
        litellm: path.join(dir, "litellm-site"),
        python: process.execPath,
        venv: path.join(dir, "venv"),
      },
    };
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify(failingConfig), { mode: 0o600 });
    try {
      const res = await fetch(`${baseUrl}/v1/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "chat-model", input: "hello" }),
      });
      expect(res.status).toBe(503);
      const json = (await res.json()) as { error: { type: string; message: string } };
      expect(json.error.type).toBe("aggregator_conversion_unavailable");
      expect(json.error.message).toContain("FAKE_LITELLM_BOOT_FAILURE_MARKER");
      expect(json.error.message).not.toContain("stderrTail is not a function");
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await writeFile(path.join(dir, "runtime.json"), JSON.stringify(runtimeConfig), {
        mode: 0o600,
      });
    }
  });

  it("serves authenticated quota and lock coordination endpoints on the aggregator /model/control path", async () => {
    const health = await fetch(`${baseUrl}/model/control/health`);
    expect(health.status).toBe(200);

    const unauthorized = await fetch(`${baseUrl}/model/control/locks/health`, {
      headers: { authorization: "Bearer wrong" },
    });
    expect(unauthorized.status).toBe(401);
    const legacyUnauthorized = await fetch(`${baseUrl}/model/control/locks/health`, {
      headers: { authorization: `Bearer ${coordinationSecret}` },
    });
    expect(legacyUnauthorized.status).toBe(401);

    const lock = await fetch(`${baseUrl}/model/control/locks/acquire`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessKey}`,
      },
      body: JSON.stringify({ key: "agent:model-x", limit: 1, ttlMs: 5000, timeoutMs: 0 }),
    });
    expect(lock.status).toBe(200);
    const lockBody = (await lock.json()) as { status: string; token: string };
    expect(lockBody.status).toBe("granted");
    const release = await fetch(`${baseUrl}/model/control/locks/release`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessKey}`,
      },
      body: JSON.stringify({ key: "agent:model-x", token: lockBody.token }),
    });
    expect(await release.json()).toEqual({ ok: true });

    const quota = await fetch(`${baseUrl}/model/control/quota/acquire`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessKey}`,
      },
      body: JSON.stringify({
        groupId: "model:chat-model",
        limitTokens: 100,
        tokens: 50,
        timeoutMs: 0,
      }),
    });
    const quotaBody = (await quota.json()) as { status: string; leaseId: string };
    expect(quotaBody.status).toBe("granted");
    const settle = await fetch(`${baseUrl}/model/control/quota/settle`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessKey}`,
      },
      body: JSON.stringify({ leaseId: quotaBody.leaseId, tokens: 10 }),
    });
    expect(await settle.json()).toEqual({ ok: true });

    // Legacy /__paseo paths remain as aliases on the same aggregator port.
    const legacyHealth = await fetch(`${baseUrl}/__paseo/locks/health`, {
      headers: { authorization: `Bearer ${accessKey}` },
    });
    expect(legacyHealth.status).toBe(200);
  });
});
