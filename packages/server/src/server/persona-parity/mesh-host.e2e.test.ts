import { createServer } from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { hashSync } from "bcryptjs";
import { WebSocket, WebSocketServer } from "ws";
import { expect, test } from "vitest";
import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { enrolledHostPin } from "./mesh-host.js";

test("production bootstrap routes typed mesh calls through authenticated enrolled hosts, reconnects and fails stale authority", async () => {
  const b = await createTestPaseoDaemon({ auth: { password: hashSync("host-password", 4) } });
  const a = await createTestPaseoDaemon();
  const http = createServer(),
    wss = new WebSocketServer({ server: http });
  let connections = 0;
  wss.on("connection", (downstream) => {
    connections++;
    const upstream = new WebSocket(`ws://127.0.0.1:${b.port}/ws`);
    const pending: (() => void)[] = [];
    upstream.on("open", () => {
      for (const send of pending.splice(0)) send();
    });
    downstream.on("message", (bytes, binary) => {
      const send = () => {
        if (upstream.readyState === 1) upstream.send(bytes, { binary });
      };
      if (upstream.readyState === 0) pending.push(send);
      else send();
    });
    upstream.on("message", (bytes, binary) => {
      if (downstream.readyState === 1) downstream.send(bytes, { binary });
    });
    upstream.on("error", () => downstream.close());
    upstream.on("close", () => downstream.close());
    downstream.on("close", () => upstream.close());
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Missing wire port");
  const local = createHostClient(`127.0.0.1:${a.port}`, {
    clientId: "owner-mesh",
    reconnect: { enabled: false },
  });
  const destination = createHostClient(`tcp://127.0.0.1:${b.port}?password=host-password`, {
    clientId: "destination",
    reconnect: { enabled: false },
  });
  const viewer = createHostClient(`127.0.0.1:${a.port}`, {
    clientId: "viewer",
    sessionPermissions: ["daemon.read", "workspace.read"],
    reconnect: { enabled: false },
  });
  const api = createPaseoApi(local);
  const mutate = (client: typeof local, operation: string, input: object) =>
    client.personaMutate("execution-mesh", operation, input as never);
  try {
    await local.connect();
    await destination.connect();
    await viewer.connect();
    const registration = await api.hosts.add({
      connection: `tcp://127.0.0.1:${address.port}?password=wrong-password`,
    });
    await expect
      .poll(async () => (await api.hosts.list()).hosts[0]?.error?.code)
      .toBe("authentication_failed");
    await api.hosts.update(registration.registrationId, {
      connection: `tcp://127.0.0.1:${address.port}?password=host-password`,
    });
    await expect
      .poll(async () => (await api.hosts.list()).hosts[0]?.status, { timeout: 15000 })
      .toBe("online");
    const nodeId = b.daemon.getServerId(),
      pin = enrolledHostPin(nodeId);
    for (const client of [local, destination]) {
      await mutate(client, "registerNode", {
        id: nodeId,
        pin,
        pool: "pool",
        platform: "linux",
        arch: "x64",
        capacity: 2,
        quota: 10,
        version: "1",
        capabilities: ["prompt"],
        heartbeatAt: Date.now(),
        revoked: false,
      });
      await mutate(client, "elect", { group: "group", center: nodeId, term: 1 });
      await mutate(client, "discover", { group: "group", peer: nodeId, pin, ttlMs: 300000 });
    }
    await mutate(local, "registerPath", {
      id: "enrolled",
      nodeId,
      pin,
      kind: "direct",
      rttMs: 1,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    });
    const opening = { connectionId: "mesh", nodeId, sessionId: "session", group: "group" };
    await expect(mutate(viewer, "connection.open", opening)).rejects.toThrow();
    await expect(
      mutate(local, "connection.open", {
        ...opening,
        connectionId: "fabricated",
        token: "payload-token",
      }),
    ).rejects.toThrow();
    expect(await mutate(local, "connection.open", opening)).toEqual({ state: "connected" });
    const forward = (operationId: string, payload: object, term = 1) =>
      mutate(local, "connection.forward", {
        connectionId: "mesh",
        frame: { operationId, group: "group", term, route: [a.daemon.getServerId()], payload },
      });
    const created = await destination.createAssistant({ name: "Original", prompt: "Original" });
    const assistant = created.assistant;
    expect(assistant.id).toBeDefined();
    const agent = await b.daemon.agentManager.createAgent(
      { provider: "codex", cwd: b.paseoHome, modeId: "ask", systemPrompt: assistant.prompt },
      undefined,
      { approveProjectResources: false, labels: { assistantId: assistant.id } },
    );
    const request = {
      taskId: agent.id,
      pool: "pool",
      capabilities: ["prompt"],
      cost: 1,
      ttlMs: 300000,
    };
    const lease = (await forward("reserve", { kind: "reserve", request })) as {
      id: string;
      fence: number;
      nodeId: string;
    };
    expect(lease.nodeId).toBe(nodeId);
    const history = {
      kind: "history",
      leaseId: lease.id,
      fence: lease.fence,
      sessionId: agent.id,
      query: { until: Date.now() + 60000 },
    };
    expect(await forward("history", history)).toMatchObject({ items: [] });
    const command = {
      id: "prompt",
      adapter: "paseo",
      sessionId: agent.id,
      method: "prompt",
      expectedRevision: agent.updatedAt.getTime(),
      params: { text: "Say hello" },
    };
    expect(
      await forward("prompt", { kind: "mutate", leaseId: lease.id, fence: lease.fence, command }),
    ).toMatchObject({ state: "completed" });
    expect(
      await forward("prompt", { kind: "mutate", leaseId: lease.id, fence: lease.fence, command }),
    ).toMatchObject({ state: "completed" });
    await expect(
      forward("prompt-changed", {
        kind: "mutate",
        leaseId: lease.id,
        fence: lease.fence,
        command: { ...command, id: "changed", expectedRevision: 1 },
      }),
    ).rejects.toThrow();
    expect(await forward("reserve", { kind: "reserve", request })).toEqual(lease);
    await expect(
      forward("forged", { kind: "reserve", request: { ...request, principal: "other" } }),
    ).rejects.toThrow();
    await api.hosts.update(registration.registrationId, { enabled: false });
    await expect(forward("disabled", { kind: "reserve", request })).rejects.toThrow();
    await api.hosts.update(registration.registrationId, { enabled: true });
    await expect
      .poll(async () => (await api.hosts.list()).hosts[0]?.status, { timeout: 15000 })
      .toBe("online");
    const beforeDrop = connections;
    for (const socket of wss.clients) socket.terminate();
    await expect.poll(() => connections, { timeout: 15000 }).toBeGreaterThan(beforeDrop);
    await expect
      .poll(async () => (await api.hosts.list()).hosts[0]?.status, { timeout: 15000 })
      .toBe("online");
    expect(await mutate(local, "connection.lost", { connectionId: "mesh", cursor: 1 })).toEqual({
      state: "suspended",
    });
    expect(await mutate(local, "connection.recover", { connectionId: "mesh" })).toEqual({
      state: "connected",
    });
    expect(connections).toBeGreaterThan(1);
    expect(await forward("reserve", { kind: "reserve", request })).toEqual(lease);
    await mutate(destination, "release", { id: lease.id, fence: lease.fence });
    await expect(
      forward("stale", {
        kind: "history",
        leaseId: lease.id,
        fence: lease.fence,
        sessionId: "original",
        query: { until: Date.now() },
      }),
    ).rejects.toThrow();
    // Loss of an expired primary advances the term; both endpoints must agree before forwarding.
    await mutate(local, "elect", { group: "group", center: "expired-primary", term: 2 });
    await mutate(local, "connection.lost", { connectionId: "mesh", cursor: 1 });
    expect(await local.personaQuery("execution-mesh", "group", { id: "group" })).toMatchObject({
      center: nodeId,
      term: 3,
    });
    await mutate(local, "connection.recover", { connectionId: "mesh" });
    await expect(forward("old-term", { kind: "reserve", request }, 1)).rejects.toThrow();
    await mutate(destination, "elect", { group: "group", center: nodeId, term: 3 });
    expect(await forward("new-term", { kind: "reserve", request }, 3)).toMatchObject({ nodeId });
    const db = new DatabaseSync(join(b.paseoHome, "paseo.db"), { readOnly: true });
    try {
      expect(
        db.prepare("SELECT state FROM persona_mesh_effects WHERE id='reserve'").get(),
      ).toMatchObject({ state: "completed" });
    } finally {
      db.close();
    }
    await mutate(local, "connection.close", { connectionId: "mesh" });
    await api.hosts.remove(registration.registrationId);
    await expect(
      mutate(local, "connection.open", { ...opening, connectionId: "removed" }),
    ).rejects.toThrow();
  } finally {
    await api.dispose();
    await local.close();
    await viewer.close();
    await destination.close();
    await a.close();
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await b.close();
  }
}, 60000);
