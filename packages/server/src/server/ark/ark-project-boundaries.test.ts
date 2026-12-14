import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { EventEmitter, getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { createArkProxyHandler } from "./ark-proxy.js";
import {
  createProjectPinnedFetch,
  ProjectEgressProxyServer,
} from "../project-call-permissions/project-egress-proxy-server.js";
import { ProjectEgressProxyCredentials } from "../project-call-permissions/project-egress-proxy-credentials.js";

vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: vi.fn(),
}));

const connection: ArkConnection = {
  id: "ark-boundary",
  endpoint: "ep-fixed",
  api_key: "KEY",
  base_url: "https://model.example/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
};
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(cleanups.splice(0).map((close) => close()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function incoming(url: string, token: string, complete = false, port = 43124) {
  const stream = new PassThrough();
  const request = Object.assign(stream, {
    url,
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    socket: { localPort: port },
  }) as unknown as IncomingMessage;
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader: vi.fn(),
    writableFinished: false,
    end: vi.fn(
      function (this: EventEmitter & { writableEnded: boolean; writableFinished: boolean }) {
        this.writableEnded = true;
        this.writableFinished = true;
        this.emit("finish");
      },
    ),
  }) as unknown as ServerResponse;
  if (complete) stream.end(JSON.stringify({ input: "hello" }));
  else stream.write('{"input":"partial');
  cleanups.push(() => {
    stream.destroy();
  });
  return { request, response, stream };
}

test.each(["http://127.0.0.1:43125/v3", "https://model.example/v3"])(
  "strict gateway rejects private target before any upstream socket: %s",
  async (baseUrl) => {
    vi.mocked(lookup).mockResolvedValue([{ address: "10.0.0.7", family: 4 }] as never);
    const plain = vi.spyOn(http, "request").mockImplementation(() => {
      throw new Error("unexpected socket");
    });
    const tls = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("unexpected socket");
    });
    const globalFetch = vi.fn<typeof fetch>(async () => new Response('{"output":[]}'));
    vi.stubGlobal("fetch", globalFetch);
    const authorize = vi.fn(async () => undefined);
    const gateway = new ArkProjectGateway({ enabled: () => true, authorize: authorize as never });
    cleanups.push(() => gateway.close());
    const lease = gateway.issue({
      connection: { ...connection, base_url: baseUrl },
      agent: "codex",
      workspaceId: "workspace-a",
      port: 43124,
      apiKey: "secret",
    });
    const fixture = incoming(new URL(lease.baseUrl).pathname + "/responses", lease.token, true);
    expect(gateway.handle(fixture.request, fixture.response)).toBe(true);
    await vi.waitFor(() => expect(fixture.response.writableEnded).toBe(true));
    expect(fixture.response.statusCode).toBe(502);
    expect(fixture.response.end).toHaveBeenCalledWith(
      expect.stringContaining("restricted or private"),
    );
    expect(authorize).toHaveBeenCalledOnce();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(plain).not.toHaveBeenCalled();
    expect(tls).not.toHaveBeenCalled();
    if (baseUrl.includes("model.example"))
      expect(lookup).toHaveBeenCalledWith("model.example", { all: true, verbatim: true });
  },
);

test.each(["deadline", "lease", "workspace", "close"])(
  "%s cancellation settles pending DNS without waiting or opening sockets",
  async (mode) => {
    if (mode === "deadline") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let release!: (addresses: Array<{ address: string; family: number }>) => void;
    const pending = new Promise<Array<{ address: string; family: number }>>((resolve) => {
      release = resolve;
    });
    vi.mocked(lookup).mockReturnValue(pending as never);
    cleanups.push(() => release([{ address: "8.8.8.8", family: 4 }]));
    const socket = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("unexpected socket");
    });
    const authorize = vi.fn(async () => undefined);
    const gateway = new ArkProjectGateway({ enabled: () => true, authorize: authorize as never });
    cleanups.push(() => gateway.close());
    const lease = gateway.issue({
      connection,
      agent: "codex",
      workspaceId: "workspace-a",
      port: 43124,
      apiKey: "secret",
    });
    const fixtures = Array.from({ length: 4 }, () =>
      incoming(new URL(lease.baseUrl).pathname + "/responses", lease.token, true),
    );
    const before = vi.mocked(lookup).mock.calls.length;
    for (const fixture of fixtures) gateway.handle(fixture.request, fixture.response);
    await vi.waitFor(() => expect(vi.mocked(lookup).mock.calls.length).toBe(before + 4));
    if (mode === "deadline") await vi.advanceTimersByTimeAsync(120000);
    else if (mode === "lease") lease.revoke();
    else if (mode === "workspace") gateway.revokeWorkspace("workspace-a");
    else gateway.close();
    await vi.waitFor(
      () => expect(fixtures.every(({ response }) => response.writableEnded)).toBe(true),
      { timeout: 250 },
    );
    expect(fixtures.every(({ response }) => response.statusCode === 504)).toBe(true);
    expect(authorize).toHaveBeenCalledTimes(4);
    expect(socket).not.toHaveBeenCalled();
    if (mode === "deadline") {
      vi.mocked(lookup).mockResolvedValue([{ address: "10.0.0.7", family: 4 }] as never);
      const next = incoming(new URL(lease.baseUrl).pathname + "/responses", lease.token, true);
      gateway.handle(next.request, next.response);
      await vi.waitFor(() => expect(next.response.writableEnded).toBe(true));
      expect(next.response.statusCode).toBe(502);
      expect(authorize).toHaveBeenCalledTimes(5);
    }
    release([{ address: "8.8.8.8", family: 4 }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(socket).not.toHaveBeenCalled();
  },
);

test.each(["abort", "resolve", "reject"])(
  "DNS abort listeners are removed after %s, including late lookup rejection",
  async (mode) => {
    const controller = new AbortController();
    let resolve!: (addresses: Array<{ address: string; family: number }>) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<Array<{ address: string; family: number }>>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const targetLookup = vi.fn(() => pending);
    const fetchTarget = createProjectPinnedFetch({
      lookup: targetLookup,
      isEnforcementEnabled: () => true,
    });
    const request = fetchTarget(connection.base_url, { signal: controller.signal });
    const rejection = expect(request).rejects.toThrow();
    await vi.waitFor(() => expect(targetLookup).toHaveBeenCalledOnce());
    if (mode === "abort") controller.abort(new Error("cancelled lookup"));
    else if (mode === "resolve") resolve([{ address: "10.0.0.7", family: 4 }]);
    else reject(new Error("lookup failed"));
    try {
      await vi.waitFor(
        () => expect(getEventListeners(controller.signal, "abort")).toHaveLength(0),
        {
          timeout: 250,
        },
      );
    } finally {
      reject(new Error("late lookup failure"));
      controller.abort();
      await rejection;
    }
  },
);

test("shared Project server stops while DNS is still pending", async () => {
  let release!: (addresses: Array<{ address: string; family: number }>) => void;
  vi.mocked(lookup).mockReturnValue(
    new Promise((resolve) => {
      release = resolve;
    }) as never,
  );
  const authorize = vi.fn(async () => undefined);
  const gateway = new ArkProjectGateway({ enabled: () => true, authorize: authorize as never });
  const server = new ProjectEgressProxyServer({
    arkGateway: gateway,
    authorizer: { authorize },
    credentials: new ProjectEgressProxyCredentials(),
  });
  const { port } = await server.start();
  const lease = gateway.issue({
    connection,
    agent: "codex",
    workspaceId: "workspace-a",
    port,
    apiKey: "secret",
  });
  const before = vi.mocked(lookup).mock.calls.length;
  const request = http.request(`${lease.baseUrl}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${lease.token}` },
  });
  request.on("error", () => {});
  request.on("response", (response) => response.resume());
  request.end(JSON.stringify({ input: "hello" }));
  try {
    await vi.waitFor(() => expect(vi.mocked(lookup).mock.calls.length).toBe(before + 1));
    let stopped = false;
    const stop = server.stop().then(() => {
      stopped = true;
      return undefined;
    });
    await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 500 });
    await stop;
  } finally {
    release([{ address: "10.0.0.7", family: 4 }]);
    request.destroy();
    await server.stop();
  }
});

test("oversized unfinished body is destroyed after its 413 response", async () => {
  const upstream = vi.fn<typeof fetch>();
  const handler = createArkProxyHandler({
    baseUrl: connection.base_url,
    wireApi: "responses",
    endpoint: connection.endpoint,
    apiKey: "secret",
    fetchImplementation: upstream,
  });
  cleanups.push(() => handler.close());
  const fixture = incoming("/v1/responses", handler.token);
  const result = handler.handle(fixture.request, fixture.response);
  fixture.stream.write(Buffer.alloc(8 * 1024 * 1024 + 1));
  await result;
  expect(fixture.response.statusCode).toBe(413);
  expect(fixture.response.writableFinished).toBe(true);
  expect(fixture.request.destroyed).toBe(true);
  expect(fixture.request.listenerCount("data")).toBe(0);
  expect(fixture.response.listenerCount("finish")).toBe(0);
  expect(upstream).not.toHaveBeenCalled();
});

test("shared Project server stops after an oversized unfinished body", async () => {
  const gateway = new ArkProjectGateway({
    enabled: () => true,
    authorize: vi.fn() as never,
    fetchImplementation: vi.fn(),
  });
  const server = new ProjectEgressProxyServer({
    arkGateway: gateway,
    authorizer: { authorize: vi.fn() },
    credentials: new ProjectEgressProxyCredentials(),
  });
  const { port } = await server.start();
  const lease = gateway.issue({
    connection,
    agent: "codex",
    workspaceId: "workspace-a",
    port,
    apiKey: "secret",
  });
  const handles = vi.spyOn(gateway, "handle");
  const request = http.request(`${lease.baseUrl}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${lease.token}`, "content-length": String(10 * 1024 * 1024) },
  });
  request.on("error", () => {});
  let status: number | undefined;
  request.on("response", (response) => {
    status = response.statusCode;
    response.resume();
  });
  request.write(Buffer.alloc(8 * 1024 * 1024 + 1));
  try {
    await vi.waitFor(() => expect(status).toBe(413));
    expect(handles.mock.calls[0]?.[1].writableFinished).toBe(true);
    expect(handles.mock.calls[0]?.[0].destroyed).toBe(true);
    let stopped = false;
    const stop = server.stop().then(() => {
      stopped = true;
      return undefined;
    });
    await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 500 });
    await stop;
  } finally {
    request.destroy();
    await server.stop();
  }
});

test("partial-body timeout settles requests and releases all concurrency slots", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const upstream = vi.fn<typeof fetch>(async () => new Response('{"output":[]}'));
  const handler = createArkProxyHandler({
    baseUrl: connection.base_url,
    wireApi: "responses",
    endpoint: "ep-fixed",
    apiKey: "secret",
    fetchImplementation: upstream,
  });
  cleanups.push(() => handler.close());
  const fixtures = Array.from({ length: 4 }, () => incoming("/v1/responses", handler.token));
  let settled = 0;
  const pending = fixtures.map(({ request, response }) =>
    handler.handle(request, response).then(() => {
      settled++;
      return undefined;
    }),
  );
  await vi.advanceTimersByTimeAsync(120000);
  expect(settled).toBe(4);
  expect(
    fixtures.every(({ response }) => response.writableEnded && response.statusCode === 504),
  ).toBe(true);
  expect(fixtures.every(({ request }) => request.destroyed)).toBe(true);
  expect(upstream).not.toHaveBeenCalled();
  const next = incoming("/v1/responses", handler.token, true);
  await handler.handle(next.request, next.response);
  expect(next.response.statusCode).toBe(200);
  await Promise.all(pending);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["lease", "workspace", "close"])(
  "%s revocation interrupts partial bodies and settles responses",
  async (mode) => {
    const upstream = vi.fn<typeof fetch>();
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: vi.fn() as never,
      fetchImplementation: upstream,
    });
    cleanups.push(() => gateway.close());
    const lease = gateway.issue({
      connection,
      agent: "codex",
      workspaceId: "workspace-a",
      port: 43124,
      apiKey: "secret",
    });
    const fixture = incoming(new URL(lease.baseUrl).pathname + "/responses", lease.token);
    gateway.handle(fixture.request, fixture.response);
    if (mode === "lease") lease.revoke();
    else if (mode === "workspace") gateway.revokeWorkspace("workspace-a");
    else gateway.close();
    await vi.waitFor(() => expect(fixture.response.writableEnded).toBe(true), { timeout: 250 });
    expect(fixture.request.destroyed).toBe(true);
    expect(fixture.request.listenerCount("data")).toBe(0);
    expect(fixture.request.listenerCount("aborted")).toBe(0);
    expect(fixture.response.listenerCount("close")).toBe(0);
    expect(fixture.response.listenerCount("finish")).toBe(0);
    expect(upstream).not.toHaveBeenCalled();
  },
);

test("shared Project server stops promptly with a stalled Ark body", async () => {
  const gateway = new ArkProjectGateway({
    enabled: () => true,
    authorize: vi.fn() as never,
    fetchImplementation: vi.fn(),
  });
  const server = new ProjectEgressProxyServer({
    arkGateway: gateway,
    authorizer: { authorize: vi.fn() },
    credentials: new ProjectEgressProxyCredentials(),
  });
  const { port } = await server.start();
  const lease = gateway.issue({
    connection,
    agent: "codex",
    workspaceId: "workspace-a",
    port,
    apiKey: "secret",
  });
  const request = http.request(`${lease.baseUrl}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${lease.token}` },
  });
  request.on("error", () => {});
  request.on("response", (response) => response.resume());
  request.write('{"input":"partial');
  const handles = vi.spyOn(gateway, "handle");
  try {
    await vi.waitFor(() => expect(handles).toHaveBeenCalled());
    let stopped = false;
    const stop = server.stop().then(() => {
      stopped = true;
      return undefined;
    });
    await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 500 });
    await stop;
  } finally {
    request.destroy();
    await server.stop();
  }
});

test.each(["lease", "workspace", "close"])(
  "%s cancellation preserves unrelated Project requests",
  async (mode) => {
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: vi.fn() as never,
      fetchImplementation: vi.fn(),
    });
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({
      workspaceId: "workspace-other",
      source: "agent_process",
    });
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    const ready = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const server = new ProjectEgressProxyServer({
      arkGateway: gateway,
      credentials,
      authorizer: { authorize: vi.fn() },
      isEnforcementEnabled: () => true,
      fetchImplementation: async (_url, init) => {
        signal = init?.signal as AbortSignal;
        await ready;
        return new Response("ordinary-ok");
      },
    });
    const { port } = await server.start();
    const request = http.request({
      hostname: "127.0.0.1",
      port,
      agent: false,
      path: "https://model.example/ordinary",
      headers: { "proxy-authorization": `Bearer ${token}` },
    });
    const result = new Promise<string>((resolve, reject) => {
      request.on("error", reject);
      request.on("response", async (response) => {
        const chunks: Buffer[] = [];
        try {
          for await (const chunk of response) chunks.push(Buffer.from(chunk));
          resolve(Buffer.concat(chunks).toString());
        } catch (error) {
          reject(error);
        }
      });
    });
    request.end();
    try {
      await vi.waitFor(() => expect(signal).toBeDefined());
      const lease = gateway.issue({
        connection,
        agent: "codex",
        workspaceId: "workspace-a",
        port,
        apiKey: "secret",
      });
      const fixture = incoming(
        new URL(lease.baseUrl).pathname + "/responses",
        lease.token,
        false,
        port,
      );
      gateway.handle(fixture.request, fixture.response);
      if (mode === "lease") lease.revoke();
      else if (mode === "workspace") gateway.revokeWorkspace("workspace-a");
      else gateway.close();
      await vi.waitFor(() => expect(fixture.response.writableEnded).toBe(true));
      expect(signal!.aborted).toBe(false);
      expect(request.destroyed).toBe(false);
      finish();
      expect(await result).toBe("ordinary-ok");
    } finally {
      finish();
      request.destroy();
      await result.catch(() => {});
      await server.stop();
    }
  },
);

test("workspace cancellation leaves another Ark lease's partial body usable", async () => {
  const upstream = vi.fn<typeof fetch>(async () => new Response('{"output":[]}'));
  const gateway = new ArkProjectGateway({
    enabled: () => true,
    authorize: vi.fn() as never,
    fetchImplementation: upstream,
  });
  cleanups.push(() => gateway.close());
  const lease = gateway.issue({
    connection,
    agent: "codex",
    workspaceId: "workspace-other",
    port: 43124,
    apiKey: "secret",
  });
  const fixture = incoming(new URL(lease.baseUrl).pathname + "/responses", lease.token);
  gateway.handle(fixture.request, fixture.response);
  gateway.revokeWorkspace("workspace-a");
  expect(fixture.request.destroyed).toBe(false);
  fixture.stream.end('"}');
  await vi.waitFor(() => expect(fixture.response.writableEnded).toBe(true));
  expect(fixture.response.statusCode).toBe(200);
  expect(upstream).toHaveBeenCalledOnce();
});
