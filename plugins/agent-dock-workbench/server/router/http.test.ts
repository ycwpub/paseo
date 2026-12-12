import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { expect, it, vi } from "vitest";
import { RouterService } from "./service.js";
import { createRouterHttpHandler } from "./http.js";
import { signatureFor } from "./ingress.js";
import { registerRouterSourceDriver } from "./drivers.js";

it("serves exact raw-body ingress with duplicate and explicit error statuses", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dock-http-"));
  const service = new RouterService(path.join(dir, "state.json"), {} as PaseoApi);
  await service.saveSource({
    id: "s",
    name: "测试",
    kind: "webhook",
    secrets: { signingSecret: "key" },
    config: {},
  });
  const handler = createRouterHttpHandler(service);
  const server = createServer((req, res) => {
    void handler(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
      return undefined;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const url = `http://127.0.0.1:${address.port}/api/sources/s/events`;
  const body =
    JSON.stringify(
      {
        specVersion: "agentdock.source.v1",
        sourceId: "s",
        eventId: "one",
        eventType: "test",
        dedupeKey: "one",
        occurredAt: new Date().toISOString(),
        object: { type: "test", id: "1" },
        traceId: "t",
        payload: {},
      },
      null,
      2,
    ) + "\n";
  const headers = {
    "x-agentdock-signature": signatureFor(body, "key"),
    "x-agentdock-timestamp": String(Date.now()),
  };
  try {
    expect((await fetch(url, { method: "POST", body, headers })).status).toBe(202);
    expect((await fetch(url, { method: "POST", body, headers })).status).toBe(200);
    expect((await fetch(url, { method: "POST", body: body + " ", headers })).status).toBe(401);
    expect(
      (
        await fetch(url.replace("/s/", "/missing/"), {
          method: "POST",
          body,
          headers,
        })
      ).status,
    ).toBe(404);
    const invalid = "{";
    expect(
      (
        await fetch(url, {
          method: "POST",
          body: invalid,
          headers: {
            ...headers,
            "x-agentdock-signature": signatureFor(invalid, "key"),
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(url, {
          method: "POST",
          body: "x".repeat(1024 * 1024 + 1),
          headers,
        })
      ).status,
    ).toBe(413);
    await service.enabled("s", false);
    expect((await fetch(url, { method: "POST", body, headers })).status).toBe(409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("persists poll emissions and checkpoints and cancels a stream on disable", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dock-driver-"));
  const service = new RouterService(path.join(dir, "state.json"), {} as PaseoApi);
  await service.saveSource({
    id: "poll",
    name: "轮询",
    kind: "poll",
    config: {},
  });
  const stop = registerRouterSourceDriver(service, "poll", {
    kind: "poll",
    intervalMs: 60000,
    poll: async () => ({
      events: [
        {
          specVersion: "agentdock.source.v1",
          sourceId: "poll",
          eventId: "p1",
          eventType: "poll",
          dedupeKey: "p1",
          occurredAt: new Date().toISOString(),
          object: { type: "test", id: "1" },
          traceId: "t",
          payload: {},
        },
      ],
      checkpoint: "cursor1",
    }),
  });
  await vi.waitFor(async () => expect((await service.snapshot()).events).toHaveLength(1));
  expect((await service.privateSource("poll")).checkpoint).toBe("cursor1");
  stop();
  await service.saveSource({
    id: "stream",
    name: "流",
    kind: "stream",
    config: {},
  });
  const cleanup = vi.fn();
  const stream = registerRouterSourceDriver(service, "stream", {
    kind: "stream",
    start: async () => cleanup,
  });
  await vi.waitFor(async () =>
    expect((await service.privateSource("stream")).status).toBe("running"),
  );
  await service.enabled("stream", false);
  await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
  await service.enabled("stream", true);
  await vi.waitFor(async () =>
    expect((await service.privateSource("stream")).status).toBe("running"),
  );
  service.close();
  await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(2));
  stream();
  await rm(dir, { recursive: true, force: true });
});
