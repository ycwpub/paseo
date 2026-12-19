import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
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

describe("aggregator runner source types (end-to-end)", () => {
  const captured: Array<{
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }> = [];
  let upstream: ReturnType<typeof createServer>;
  let upstreamPort = 0;
  let runnerPort = 0;
  let dir = "";
  let child: ReturnType<typeof spawn>;
  let baseUrl = "";

  beforeAll(async () => {
    const handleUpstreamRequest: Parameters<typeof createServer>[0] = (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        captured.push({ method: req.method, url: req.url, headers: req.headers, body });
        if (req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          const userAgent = String(req.headers["user-agent"] ?? "");
          if (/codex/i.test(userAgent)) {
            res.end(
              JSON.stringify({
                models: [{ slug: "ferry-codex-only", display_name: "Ferry Codex" }],
              }),
            );
          } else {
            res.end(JSON.stringify({ object: "list", data: [{ id: "claude-only" }] }));
          }
          return;
        }
        if (req.url === "/custom/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              object: "list",
              data: [{ id: "thirdparty", display_name: "Custom Third Party" }],
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    };
    upstream = createServer(handleUpstreamRequest);
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    upstreamPort = (upstream.address() as { port: number }).port;

    runnerPort = await freePort();
    dir = await mkdtemp(path.join(tmpdir(), "agg-sources-"));
    const runtime = {
      host: "127.0.0.1",
      port: runnerPort,
      maxBodyBytes: 1024 * 1024,
      targets: [
        {
          id: "ferry",
          name: "Ferry",
          sourceType: "ferry",
          baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
          wireApis: ["responses", "chat_completions", "messages"],
          auth: { type: "none" },
          modelConfigs: {
            "ferry-codex-only": { modelName: "Ferry Codex Model" },
          },
          match: { enabled: true, match: "prefix", pattern: "ferry-", priority: 100 },
        },
        {
          id: "ark-responses",
          name: "Ark Responses",
          sourceType: "ark",
          baseUrl: `http://127.0.0.1:${upstreamPort}/api`,
          wireApis: ["responses"],
          auth: { type: "none" },
          models: ["ep-resp"],
          modelConfigs: {
            "ep-resp": {
              modelName: "deepseek-v4-1-flash-261214",
              displayName: "DeepSeek V4.1 Flash",
              contextWindow: 200_000,
              reasoningEfforts: ["low", "high"],
              priority: 120,
            },
          },
          modelQuotas: { "ep-resp": 120_000 },
          modelConcurrency: { "ep-resp": 4 },
          modelMapping: { prefix: "ark-r-" },
          match: { enabled: true, match: "prefix", pattern: "ark-r-", priority: 90 },
        },
        {
          id: "ark-chat",
          name: "Ark Chat",
          sourceType: "ark",
          baseUrl: `http://127.0.0.1:${upstreamPort}/api`,
          wireApis: ["chat_completions"],
          auth: { type: "none" },
          models: ["ep-chat"],
          modelMapping: { prefix: "ark-c-" },
          match: { enabled: true, match: "prefix", pattern: "ark-c-", priority: 89 },
        },
        {
          id: "ark-messages",
          name: "Ark Messages",
          sourceType: "ark",
          baseUrl: `http://127.0.0.1:${upstreamPort}/api`,
          wireApis: ["messages"],
          auth: { type: "none" },
          models: ["ep-msg"],
          modelConfigs: { "ep-msg": { priority: 50 } },
          modelMapping: { prefix: "ark-m-" },
          match: { enabled: true, match: "prefix", pattern: "ark-m-", priority: 88 },
        },
        {
          id: "custom",
          name: "Custom Third Party",
          sourceType: "custom",
          baseUrl: `http://127.0.0.1:${upstreamPort}/custom/v1`,
          wireApi: "chat_completions",
          auth: { type: "none" },
          models: ["manual"],
          modelMapping: { prefix: "custom-" },
          match: { enabled: true, match: "prefix", pattern: "custom-", priority: 130 },
        },
      ],
      routes: [],
    };
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify(runtime), { mode: 0o600 });
    child = spawn(process.execPath, [RUNNER], {
      env: {
        ...process.env,
        AGGREGATOR_RUNTIME: path.join(dir, "runtime.json"),
        AGGREGATOR_PORT: String(runnerPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", () => {});
    baseUrl = `http://127.0.0.1:${runnerPort}`;
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const response = await fetch(`${baseUrl}/healthz`);
        if (response.ok) break;
      } catch {
        /* not ready */
      }
      if (Date.now() > deadline) throw new Error("runner did not become healthy");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 30_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    if (child) await once(child, "exit").catch(() => {});
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  it("lists Ferry models from its list API and Ark manual models with metadata", async () => {
    const response = await fetch(`${baseUrl}/v1/models`);
    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      data: Array<Record<string, unknown>>;
    };
    // Unset model priority inherits target match priority; explicit model priority wins;
    // ties preserve target and entry order.
    const ids = json.data.map((entry) => entry.id);
    expect(ids).toEqual([
      "custom-manual",
      "custom-thirdparty",
      "ark-r-ep-resp",
      "ferry-codex-only",
      "ark-c-ep-chat",
      "ark-m-ep-msg",
    ]);
    expect(json.data.map((entry) => entry.priority)).toEqual([130, 130, 120, 100, 89, 50]);
    const arkModel = json.data.find((entry) => entry.id === "ark-r-ep-resp")!;
    expect(arkModel.upstream_listed).toBeUndefined();
    expect(json.data.find((entry) => entry.id === "ferry-codex-only")).toMatchObject({
      upstream_listed: true,
    });
    expect(arkModel).toMatchObject({
      display_name: "DeepSeek V4.1 Flash",
      model_name: "deepseek-v4-1-flash-261214",
      context_window: 200_000,
      targetId: "ark-responses",
      target_id: "ark-responses",
      upstreamId: "ep-resp",
      upstream_id: "ep-resp",
      source_type: "ark",
      wire_apis: ["responses"],
      tokens_per_minute: 120_000,
      max_concurrency: 4,
      supported_reasoning_levels: [
        { effort: "low", description: "low" },
        { effort: "high", description: "high" },
      ],
    });
    const ferryModel = json.data.find((entry) => entry.id === "ferry-codex-only")!;
    expect(ferryModel).toMatchObject({
      display_name: "Ferry Codex Model",
      model_name: "Ferry Codex Model",
    });
    // Ark has no models API, so the runner must not probe `/api/models`.
    expect(captured.some((request) => request.url === "/api/models")).toBe(false);
    const modelsRequest = captured.find((request) => request.url === "/v1/models");
    expect(modelsRequest?.headers["user-agent"]).toBe("codex");
    const customModelsRequest = captured.find((request) => request.url === "/custom/v1/models");
    expect(customModelsRequest).toBeTruthy();
    expect(String(customModelsRequest?.headers["user-agent"] ?? "")).not.toMatch(/codex/i);
  });

  it("lists every enabled target model regardless of wire API and forwards the agent identity", async () => {
    const responsesRes = await fetch(`${baseUrl}/v1/models?wire_api=responses`);
    expect(responsesRes.status).toBe(200);
    const responsesJson = (await responsesRes.json()) as {
      data: Array<{ id: string }>;
    };
    expect(responsesJson.data.map((entry) => entry.id)).toEqual([
      "custom-manual",
      "custom-thirdparty",
      "ark-r-ep-resp",
      "ferry-codex-only",
      "ark-c-ep-chat",
      "ark-m-ep-msg",
    ]);

    const messagesBefore = captured.length;
    const messagesRes = await fetch(`${baseUrl}/v1/models?wire_api=messages&agent=claude`);
    expect(messagesRes.status).toBe(200);
    const messagesJson = (await messagesRes.json()) as {
      data: Array<{ id: string }>;
    };
    expect(messagesJson.data.map((entry) => entry.id)).toEqual([
      "custom-manual",
      "custom-thirdparty",
      "ark-r-ep-resp",
      "claude-only",
      "ark-c-ep-chat",
      "ark-m-ep-msg",
    ]);
    const catalogRequest = captured
      .slice(messagesBefore)
      .find((request) => request.url === "/v1/models");
    expect(catalogRequest?.headers["user-agent"]).toBe("claude");

    const invalidRes = await fetch(`${baseUrl}/v1/models?wire_api=bogus`);
    expect(invalidRes.status).toBe(400);
    expect(await invalidRes.json()).toMatchObject({
      error: {
        type: "aggregator_unsupported_protocol",
        message: expect.stringContaining("协议不支持"),
      },
    });

    const invalidAgentRes = await fetch(`${baseUrl}/v1/models?agent=unknown`);
    expect(invalidAgentRes.status).toBe(400);
    expect(await invalidAgentRes.json()).toMatchObject({
      error: { type: "aggregator_invalid_agent" },
    });
  });

  it("converts protocols outside a target's supported array to its first native wire API", async () => {
    const before = captured.length;
    const response = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ark-c-ep-chat",
        max_tokens: 32,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { type?: string; role?: string };
    expect(json).toMatchObject({ type: "message", role: "assistant" });
    const forwarded = captured.slice(before);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.url).toBe("/api/v3/chat/completions");
    const upstreamBody = JSON.parse(forwarded[0]!.body) as Record<string, unknown>;
    expect(upstreamBody.model).toBe("ep-chat");
    expect(upstreamBody.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("applies unified ferry / ark / custom wire API suffix mappings and strips model prefix", async () => {
    const cases: Array<{
      incoming: string;
      model: string;
      upstreamPath: string;
      upstreamModel: string;
    }> = [
      {
        incoming: "/v1/responses",
        model: "ferry-codex-only",
        upstreamPath: "/v1/responses",
        upstreamModel: "ferry-codex-only",
      },
      {
        incoming: "/v1/responses",
        model: "ark-r-ep-resp",
        upstreamPath: "/api/v3/responses",
        upstreamModel: "ep-resp",
      },
      {
        incoming: "/v1/chat/completions",
        model: "ark-c-ep-chat",
        upstreamPath: "/api/v3/chat/completions",
        upstreamModel: "ep-chat",
      },
      {
        incoming: "/v1/messages",
        model: "ark-m-ep-msg",
        upstreamPath: "/api/compatible/v1/messages",
        upstreamModel: "ep-msg",
      },
      {
        incoming: "/v1/chat/completions",
        model: "custom-thirdparty",
        upstreamPath: "/custom/v1/chat/completions",
        upstreamModel: "thirdparty",
      },
    ];
    for (const testCase of cases) {
      const before = captured.length;
      const response = await fetch(`${baseUrl}${testCase.incoming}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: testCase.model, input: "hi", messages: [] }),
      });
      expect(response.status).toBe(200);
      const request = captured.slice(before).at(-1)!;
      expect(request.url).toBe(testCase.upstreamPath);
      expect(JSON.parse(request.body).model).toBe(testCase.upstreamModel);
    }
  });
});
