import type { Request, Response } from "express";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { ProcessIdentity, ProcessSnapshot } from "./external-session-discovery.js";
import type { ExternalSessionAdapter } from "./external-session-adapter.js";
import {
  createExternalSessionManager,
  type ExternalSessionBinding,
  type ExternalSessionManager,
} from "./external-session-manager.js";
import { createExternalSessionRoute } from "./external-session-route.js";

function identity(overrides: Partial<ProcessIdentity> = {}): ProcessIdentity {
  return {
    pid: 1001,
    startTime: 1_000_000,
    executable: "claude",
    uid: 501,
    sourceEndpoint: "/dev/ttys001",
    nativeSession: "sess-a",
    ...overrides,
  };
}

function snapshot(overrides: Partial<ProcessSnapshot> = {}): ProcessSnapshot {
  return identity(overrides);
}

function createManager(
  overrides: Parameters<typeof createExternalSessionManager>[0] = {},
): ExternalSessionManager {
  return createExternalSessionManager(overrides);
}

function createAdapter(processes: ProcessSnapshot[] = []): ExternalSessionAdapter {
  return {
    listProcesses: vi.fn(async () => processes),
    resolveTtyOwner: vi.fn(async () => [] as ProcessSnapshot[]),
    readEndpointOutput: vi.fn(async () => ""),
    sendInput: vi.fn(async () => undefined),
  };
}

function attachBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    identity: identity(),
    exclusiveLease: true,
    requireIsolation: false,
    ...overrides,
  };
}

function sendBody(
  bindingId: string,
  input = "status",
  expectedGeneration = 1,
  expectedCursor = 0,
  snapshotOverride: ProcessIdentity = identity(),
): Record<string, unknown> {
  return {
    bindingId,
    input,
    expectedGeneration,
    expectedCursor,
    snapshot: snapshotOverride,
  };
}

function createResponseHarness() {
  let statusCode = 200;
  let body: unknown = undefined;
  const response = {
    headersSent: false,
    setHeader: vi.fn(),
    status: vi.fn((value: number) => {
      statusCode = value;
      return response;
    }),
    send: vi.fn((value: string) => {
      body = value;
      return response;
    }),
    json: vi.fn((value: unknown) => {
      body = value;
      return response;
    }),
  } as unknown as Response;
  return {
    response,
    getStatusCode: () => statusCode,
    getBody: () => body,
  };
}

function createRequest(
  options: {
    remoteAddress?: string;
    body?: string;
    method?: string;
  } = {},
): { request: Request; bodyRead: Mock } {
  const bodyRead = vi.fn();
  const chunks = [Buffer.from(options.body ?? "", "utf8")];
  const request = {
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
    method: options.method ?? "POST",
    [Symbol.asyncIterator]: () => {
      let index = 0;
      return {
        next: () => {
          bodyRead();
          if (index >= chunks.length) {
            return Promise.resolve({ done: true, value: undefined });
          }
          const value = chunks[index];
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  } as unknown as Request;
  return { request, bodyRead };
}

interface AttachResponseBody {
  binding: ExternalSessionBinding;
}

interface SendResponseBody {
  binding: ExternalSessionBinding;
}

interface ReasonBody {
  reason: string;
}

interface ListResponseBody {
  bindings: ExternalSessionBinding[];
}

interface DiscoverResponseBody {
  sessions: unknown[];
  processes: ProcessSnapshot[];
}

describe("external session route", () => {
  it("rejects a non-loopback attach with 403 before reading the body", async () => {
    const manager = createManager();
    const attachSpy = vi.spyOn(manager, "attach");
    const route = createExternalSessionRoute({
      manager,
      adapter: createAdapter(),
      logger: { warn: vi.fn() },
    });
    const { request, bodyRead } = createRequest({
      remoteAddress: "10.0.0.8",
      body: JSON.stringify(attachBody()),
    });
    const harness = createResponseHarness();

    await route.attach(request, harness.response);

    expect(harness.getStatusCode()).toBe(403);
    expect(bodyRead).not.toHaveBeenCalled();
    expect(attachSpy).not.toHaveBeenCalled();
  });

  it("attaches an exclusive-lease session and returns the binding", async () => {
    const manager = createManager();
    const route = createExternalSessionRoute({
      manager,
      adapter: createAdapter(),
      logger: { warn: vi.fn() },
    });
    const harness = createResponseHarness();

    await route.attach(
      createRequest({ body: JSON.stringify(attachBody()) }).request,
      harness.response,
    );

    expect(harness.getStatusCode()).toBe(200);
    const body = harness.getBody() as AttachResponseBody;
    expect(body.binding.pid).toBe(1001);
    expect(body.binding.exclusiveLease).toBe(true);
    expect(body.binding.generation).toBe(1);
  });

  it("refuses attach under strict isolation when the lease is shared", async () => {
    const manager = createManager();
    const route = createExternalSessionRoute({
      manager,
      adapter: createAdapter(),
      logger: { warn: vi.fn() },
    });
    const harness = createResponseHarness();

    await route.attach(
      createRequest({
        body: JSON.stringify(attachBody({ exclusiveLease: false, requireIsolation: true })),
      }).request,
      harness.response,
    );

    expect(harness.getStatusCode()).toBe(400);
    expect((harness.getBody() as ReasonBody).reason).toBe("isolation-refused");
  });

  it("rejects an attach body missing a required identity field as invalid-identity", async () => {
    const manager = createManager();
    const route = createExternalSessionRoute({
      manager,
      adapter: createAdapter(),
      logger: { warn: vi.fn() },
    });
    const harness = createResponseHarness();
    const badBody = attachBody({ identity: { pid: 1001, startTime: 1_000_000 } });

    await route.attach(createRequest({ body: JSON.stringify(badBody) }).request, harness.response);

    expect(harness.getStatusCode()).toBe(400);
    expect((harness.getBody() as ReasonBody).reason).toBe("invalid-identity");
  });

  it("sends input through the adapter after a successful manager.send", async () => {
    const manager = createManager();
    const adapter = createAdapter();
    const route = createExternalSessionRoute({
      manager,
      adapter,
      logger: { warn: vi.fn() },
    });
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const harness = createResponseHarness();

    await route.send(
      createRequest({
        body: JSON.stringify(sendBody(attached.binding.bindingId, "status")),
      }).request,
      harness.response,
    );

    expect(harness.getStatusCode()).toBe(200);
    expect(adapter.sendInput).toHaveBeenCalledTimes(1);
    expect(adapter.sendInput).toHaveBeenCalledWith("/dev/ttys001", "status");
    const body = harness.getBody() as SendResponseBody;
    expect(body.binding.generation).toBe(2);
    expect(body.binding.cursor).toBe(1);
  });

  it("rejects send to a shared terminal with shared-input-conflict", async () => {
    const manager = createManager();
    const adapter = createAdapter();
    const route = createExternalSessionRoute({
      manager,
      adapter,
      logger: { warn: vi.fn() },
    });
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: false,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const harness = createResponseHarness();

    await route.send(
      createRequest({
        body: JSON.stringify(sendBody(attached.binding.bindingId)),
      }).request,
      harness.response,
    );

    expect(harness.getStatusCode()).toBe(400);
    expect((harness.getBody() as ReasonBody).reason).toBe("shared-input-conflict");
    expect(adapter.sendInput).not.toHaveBeenCalled();
  });

  it("rejects send when the binding has no source endpoint as endpoint-missing", async () => {
    const manager = createManager();
    const adapter = createAdapter();
    const route = createExternalSessionRoute({
      manager,
      adapter,
      logger: { warn: vi.fn() },
    });
    const attached = manager.attach({
      identity: identity({ sourceEndpoint: null }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const harness = createResponseHarness();

    await route.send(
      createRequest({
        body: JSON.stringify(
          sendBody(attached.binding.bindingId, "status", 1, 0, identity({ sourceEndpoint: null })),
        ),
      }).request,
      harness.response,
    );

    expect(harness.getStatusCode()).toBe(400);
    expect((harness.getBody() as ReasonBody).reason).toBe("endpoint-missing");
    expect(adapter.sendInput).not.toHaveBeenCalled();
  });

  it("returns 500 and logs only the error when the adapter write fails", async () => {
    const manager = createManager();
    const adapter = createAdapter();
    (adapter.sendInput as Mock).mockRejectedValue(new Error("EACCES"));
    const logger = { warn: vi.fn() };
    const route = createExternalSessionRoute({ manager, adapter, logger });
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const secretInput = "top-secret-command-9f3a";
    const harness = createResponseHarness();

    await route.send(
      createRequest({
        body: JSON.stringify(sendBody(attached.binding.bindingId, secretInput)),
      }).request,
      harness.response,
    );

    expect(harness.getStatusCode()).toBe(500);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const serialized = logger.warn.mock.calls.map((call) => JSON.stringify(call));
    expect(serialized.join("\n")).not.toContain(secretInput);
  });

  it("detaches a binding and reflects the removal on repeat", async () => {
    const manager = createManager();
    const route = createExternalSessionRoute({
      manager,
      adapter: createAdapter(),
      logger: { warn: vi.fn() },
    });
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");

    const first = createResponseHarness();
    await route.detach(
      createRequest({ body: JSON.stringify({ bindingId: attached.binding.bindingId }) }).request,
      first.response,
    );
    expect(first.getStatusCode()).toBe(200);
    expect((first.getBody() as { detached: boolean }).detached).toBe(true);

    const second = createResponseHarness();
    await route.detach(
      createRequest({ body: JSON.stringify({ bindingId: attached.binding.bindingId }) }).request,
      second.response,
    );
    expect((second.getBody() as { detached: boolean }).detached).toBe(false);
  });

  it("lists current bindings", async () => {
    const manager = createManager();
    const route = createExternalSessionRoute({
      manager,
      adapter: createAdapter(),
      logger: { warn: vi.fn() },
    });
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const harness = createResponseHarness();

    route.list(createRequest({ method: "GET" }).request, harness.response);

    expect(harness.getStatusCode()).toBe(200);
    const body = harness.getBody() as ListResponseBody;
    expect(body.bindings).toHaveLength(1);
    expect(body.bindings[0]?.bindingId).toBe(attached.binding.bindingId);
  });

  it("discovers external sessions from the adapter process list", async () => {
    const processes = [
      snapshot({ pid: 1001, sourceEndpoint: "/dev/ttys001" }),
      snapshot({ pid: 2, sourceEndpoint: null }),
    ];
    const route = createExternalSessionRoute({
      manager: createManager(),
      adapter: createAdapter(processes),
      logger: { warn: vi.fn() },
    });
    const harness = createResponseHarness();

    await route.discover(createRequest({ method: "GET" }).request, harness.response);

    expect(harness.getStatusCode()).toBe(200);
    const body = harness.getBody() as DiscoverResponseBody;
    expect(body.processes).toHaveLength(2);
    expect(body.sessions).toHaveLength(1);
  });
});
