import { describe, expect, it } from "vitest";
import type { ProcessIdentity, ProcessSnapshot } from "./external-session-discovery.js";
import type { ExternalSessionAdapter } from "./external-session-adapter.js";
import { createExternalSessionManager } from "./external-session-manager.js";
import {
  ExternalSessionSession,
  sanitizeExternalSessionBinding,
} from "./external-session-session.js";
import type { ExternalSessionRuntime } from "./external-session-runtime.js";
import type { SessionInboundMessage } from "../server/messages.js";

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

function makeAdapter(
  processes: ProcessSnapshot[],
  sendInput: (endpoint: string, input: string) => Promise<void> = async () => undefined,
): ExternalSessionAdapter {
  return {
    listProcesses: async () => processes,
    resolveTtyOwner: async () => [],
    readEndpointOutput: async () => "",
    sendInput,
  };
}

function makeSession(runtime: ExternalSessionRuntime | undefined) {
  const emitted: unknown[] = [];
  const session = new ExternalSessionSession(runtime, (message) => emitted.push(message));
  return {
    session,
    last: () => emitted[emitted.length - 1],
    all: () => emitted,
  };
}

function makeRuntime(
  processes: ProcessSnapshot[] = [],
  sendInput: (endpoint: string, input: string) => Promise<void> = async () => undefined,
): ExternalSessionRuntime {
  return {
    manager: createExternalSessionManager({}),
    adapter: makeAdapter(processes, sendInput),
  };
}

describe("ExternalSessionSession", () => {
  it("discover 返回脱敏会话列表，不含进程输入", async () => {
    const { session, last } = makeSession(
      makeRuntime([
        snapshot({ sourceEndpoint: "/dev/ttys001" }),
        snapshot({ pid: 1, executable: "/sbin/launchd", sourceEndpoint: null }),
      ]),
    );
    await session.dispatch({
      type: "externalSession.discover.request",
      requestId: "d1",
    } as SessionInboundMessage);
    const response = last() as { type: string; payload: { sessions: unknown[] } };
    expect(response.type).toBe("externalSession.discover.response");
    expect(response.payload.sessions).toHaveLength(1);
    expect(JSON.stringify(response)).not.toContain("input");
  });

  it("list 返回空绑定列表（未 attach）", async () => {
    const { session, last } = makeSession(makeRuntime());
    await session.dispatch({
      type: "externalSession.list.request",
      requestId: "l1",
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "externalSession.list.response",
      payload: { requestId: "l1", bindings: [] },
    });
  });

  it("attach 成功返回脱敏绑定", async () => {
    const { session, last } = makeSession(makeRuntime());
    await session.dispatch({
      type: "externalSession.attach.request",
      requestId: "a1",
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    } as SessionInboundMessage);
    const response = last() as {
      type: string;
      payload: { outcome: { ok: boolean; binding?: Record<string, unknown> } };
    };
    expect(response.payload.outcome.ok).toBe(true);
    expect(response.payload.outcome.binding?.pid).toBe(1001);
    expect(JSON.stringify(response)).not.toContain("input");
  });

  it("attach 严格隔离下共享租约返回拒绝 outcome", async () => {
    const { session, last } = makeSession(makeRuntime());
    await session.dispatch({
      type: "externalSession.attach.request",
      requestId: "a2",
      identity: identity(),
      exclusiveLease: false,
      requireIsolation: true,
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "externalSession.attach.response",
      payload: { requestId: "a2", outcome: { ok: false, reason: "isolation-refused" } },
    });
  });

  it("send 身份重核失败返回 stale-identity", async () => {
    const runtime = makeRuntime();
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.send.request",
      requestId: "s1",
      bindingId: attached.binding.bindingId,
      input: "status",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity({ startTime: 9_999_999 }),
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "externalSession.send.response",
      payload: { requestId: "s1", outcome: { ok: false, reason: "stale-identity" } },
    });
  });

  it("send 受控输入成功推进 generation/cursor", async () => {
    const runtime = makeRuntime();
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.send.request",
      requestId: "s2",
      bindingId: attached.binding.bindingId,
      input: "ls",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    } as SessionInboundMessage);
    const response = last() as {
      payload: { outcome: { ok: boolean; binding?: { generation: number; cursor: number } } };
    };
    expect(response.payload.outcome.ok).toBe(true);
    expect(response.payload.outcome.binding?.generation).toBe(2);
    expect(response.payload.outcome.binding?.cursor).toBe(1);
  });

  it("send 拒绝时 input 不进响应/错误信息", async () => {
    const runtime = makeRuntime();
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: false,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.send.request",
      requestId: "s3",
      bindingId: attached.binding.bindingId,
      input: "SECRET_PASSWORD",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    } as SessionInboundMessage);
    const serialized = JSON.stringify(last());
    expect(serialized).not.toContain("SECRET_PASSWORD");
    expect(last()).toMatchObject({
      type: "externalSession.send.response",
      payload: { requestId: "s3", outcome: { ok: false, reason: "shared-input-conflict" } },
    });
  });

  it("send 成功写入真实 tty（adapter.sendInput 被调用一次）", async () => {
    const calls: Array<{ endpoint: string; input: string }> = [];
    const runtime = makeRuntime([], async (endpoint, input) => {
      calls.push({ endpoint, input });
    });
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.send.request",
      requestId: "s4",
      bindingId: attached.binding.bindingId,
      input: "ls -la",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    } as SessionInboundMessage);
    expect(calls).toEqual([{ endpoint: "/dev/ttys001", input: "ls -la" }]);
    expect(last()).toMatchObject({
      type: "externalSession.send.response",
      payload: { requestId: "s4", outcome: { ok: true } },
    });
  });

  it("send 无源终端返回 endpoint-missing 且不调用 sendInput", async () => {
    const calls: Array<{ endpoint: string; input: string }> = [];
    const runtime = makeRuntime([], async (endpoint, input) => {
      calls.push({ endpoint, input });
    });
    const attached = runtime.manager.attach({
      identity: identity({ sourceEndpoint: null }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.send.request",
      requestId: "s5",
      bindingId: attached.binding.bindingId,
      input: "ls",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity({ sourceEndpoint: null }),
    } as SessionInboundMessage);
    expect(calls).toHaveLength(0);
    expect(last()).toMatchObject({
      type: "externalSession.send.response",
      payload: { requestId: "s5", outcome: { ok: false, reason: "endpoint-missing" } },
    });
  });

  it("send 写入失败返回 send-input-failed 且不回滚 generation", async () => {
    const runtime = makeRuntime([], async () => {
      throw new Error("tty write failed");
    });
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.send.request",
      requestId: "s6",
      bindingId: attached.binding.bindingId,
      input: "ls",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "externalSession.send.response",
      payload: { requestId: "s6", outcome: { ok: false, reason: "send-input-failed" } },
    });
    expect(runtime.manager.get(attached.binding.bindingId)?.generation).toBe(2);
    expect(runtime.manager.get(attached.binding.bindingId)?.cursor).toBe(1);
  });

  it("detach 只解除绑定并返回 detached 布尔值", async () => {
    const runtime = makeRuntime();
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const { session, last } = makeSession(runtime);
    await session.dispatch({
      type: "externalSession.detach.request",
      requestId: "x1",
      bindingId: attached.binding.bindingId,
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "externalSession.detach.response",
      payload: { requestId: "x1", detached: true },
    });
    await session.dispatch({
      type: "externalSession.detach.request",
      requestId: "x2",
      bindingId: attached.binding.bindingId,
    } as SessionInboundMessage);
    expect(last()).toMatchObject({
      type: "externalSession.detach.response",
      payload: { requestId: "x2", detached: false },
    });
  });

  it("非 externalSession.* 消息不处理", () => {
    const { session, all } = makeSession(undefined);
    const result = session.dispatch({
      type: "modelApi.status.get.request",
      requestId: "m1",
    } as SessionInboundMessage);
    expect(result).toBeUndefined();
    expect(all()).toHaveLength(0);
  });

  it("sanitizeExternalSessionBinding 显式复制允许字段", () => {
    const runtime = makeRuntime();
    const attached = runtime.manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const sanitized = sanitizeExternalSessionBinding(attached.binding);
    expect(sanitized).toEqual(attached.binding);
    expect("input" in sanitized).toBe(false);
  });
});
