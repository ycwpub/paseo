import { describe, expect, it, vi } from "vitest";
import { ExternalSessionRpcClient } from "./external-session-rpc-client.js";

const identity = {
  pid: 1001,
  startTime: 1_000_000,
  executable: "claude",
  uid: 501,
  sourceEndpoint: "/dev/ttys001",
  nativeSession: "sess-a",
};

const binding = {
  bindingId: "b-1",
  ...identity,
  exclusiveLease: true,
  shared: false,
  generation: 1,
  cursor: 0,
  maxCursor: 10_000,
  leasedUntil: 2_000_000,
  attachedAt: 1_000_000,
};

const discoverPayload = {
  requestId: "req-discover",
  sessions: [{ identity, exclusiveLease: true, shared: false }],
};
const listPayload = { requestId: "req-list", bindings: [binding] };
const attachPayload = { requestId: "req-attach", outcome: { ok: true, binding } };
const sendPayload = { requestId: "req-send", outcome: { ok: true, binding } };
const detachPayload = { requestId: "req-detach", detached: true };

describe("ExternalSessionRpcClient", () => {
  it("capability 不支持时抛错且不发送请求", async () => {
    const sendRequest = vi.fn();
    const client = new ExternalSessionRpcClient(sendRequest, () => false);
    await expect(client.discover()).rejects.toThrow("Daemon does not support externalSession");
    await expect(client.list()).rejects.toThrow("Daemon does not support externalSession");
    await expect(
      client.attach({ identity, exclusiveLease: true, requireIsolation: false }),
    ).rejects.toThrow("Daemon does not support externalSession");
    await expect(
      client.send({
        bindingId: "b-1",
        input: "x",
        expectedGeneration: 1,
        expectedCursor: 0,
        snapshot: identity,
      }),
    ).rejects.toThrow("Daemon does not support externalSession");
    await expect(client.detach("b-1")).rejects.toThrow("Daemon does not support externalSession");
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("discover 返回脱敏会话 payload", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => discoverPayload),
      () => true,
    );
    await expect(client.discover({ requestId: "req-discover" })).resolves.toEqual(discoverPayload);
  });

  it("list 返回绑定列表 payload", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => listPayload),
      () => true,
    );
    await expect(client.list({ requestId: "req-list" })).resolves.toEqual(listPayload);
  });

  it("attach 返回 outcome payload", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => attachPayload),
      () => true,
    );
    await expect(
      client.attach(
        { identity, exclusiveLease: true, requireIsolation: false },
        { requestId: "req-attach" },
      ),
    ).resolves.toEqual(attachPayload);
  });

  it("send 返回 outcome payload", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => sendPayload),
      () => true,
    );
    await expect(
      client.send(
        {
          bindingId: "b-1",
          input: "x",
          expectedGeneration: 1,
          expectedCursor: 0,
          snapshot: identity,
        },
        { requestId: "req-send" },
      ),
    ).resolves.toEqual(sendPayload);
  });

  it("detach 返回 detached payload", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => detachPayload),
      () => true,
    );
    await expect(client.detach("b-1", { requestId: "req-detach" })).resolves.toEqual(detachPayload);
  });

  it("requestId 不匹配时抛错", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => ({ ...discoverPayload, requestId: "wrong" })),
      () => true,
    );
    await expect(client.discover({ requestId: "req-discover" })).rejects.toThrow(
      "External session response requestId mismatch",
    );
  });

  it("非法 timeout 抛错", async () => {
    const client = new ExternalSessionRpcClient(
      vi.fn(async () => discoverPayload),
      () => true,
    );
    await expect(client.discover({ timeout: -1 })).rejects.toThrow();
  });
});
