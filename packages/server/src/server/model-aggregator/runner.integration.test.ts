import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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
          models: ["static-only"],
          modelMapping: { prefix: "team/", renames: { "ep-abc": "renamed" } },
        },
        {
          id: "duplicate",
          name: "Duplicate",
          baseUrl: `http://127.0.0.1:${ark.port}/api/v3`,
          auth: { type: "bearer", secret: "ark-secret" },
          models: ["team/renamed"],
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

  it("healthz reports ok", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, service: "paseo-model-aggregator" });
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
    expect(mapped).toMatchObject({ target_id: "mapped", upstream_id: "ep-abc" });
    expect(json.data.filter((m: { id?: string }) => m.id === "team/renamed")).toHaveLength(1);
    expect(json.conflicts).toEqual([{ model: "team/renamed", targetIds: ["mapped", "duplicate"] }]);
  });
});
