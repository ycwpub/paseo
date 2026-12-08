import { describe, expect, it, vi } from "vitest";
import { ModelApiRpcClient } from "./model-api-rpc-client.js";

const statusPayload = {
  requestId: "req-status",
  enabled: true,
  view: {
    provider: "mir",
    providerSupported: true,
    grantAliases: ["default"],
    maxBodyBytes: 1_000_000,
    maxConcurrency: 4,
    defaultDeadlineMs: 300_000,
    clientTokenSet: true,
  },
};

const invocationsPayload = {
  requestId: "req-invocations",
  invocations: [
    {
      id: "inv-1",
      model: "default",
      status: "completed",
      createdAt: 1,
      deadlineAt: 2,
      result: "ok",
      error: null,
    },
  ],
};

describe("ModelApiRpcClient", () => {
  it("capability 不支持时抛错且不发送请求", async () => {
    const sendRequest = vi.fn();
    const client = new ModelApiRpcClient(sendRequest, () => false);
    await expect(client.getModelApiStatus()).rejects.toThrow("Daemon does not support modelApi");
    await expect(client.listModelApiInvocations()).rejects.toThrow(
      "Daemon does not support modelApi",
    );
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("getModelApiStatus 返回脱敏状态 payload", async () => {
    const client = new ModelApiRpcClient(
      vi.fn(async () => statusPayload),
      () => true,
    );
    await expect(client.getModelApiStatus({ requestId: "req-status" })).resolves.toEqual(
      statusPayload,
    );
  });

  it("listModelApiInvocations 返回调用列表 payload", async () => {
    const client = new ModelApiRpcClient(
      vi.fn(async () => invocationsPayload),
      () => true,
    );
    await expect(client.listModelApiInvocations({ requestId: "req-invocations" })).resolves.toEqual(
      invocationsPayload,
    );
  });

  it("requestId 不匹配时抛错", async () => {
    const client = new ModelApiRpcClient(
      vi.fn(async () => ({ ...statusPayload, requestId: "wrong" })),
      () => true,
    );
    await expect(client.getModelApiStatus({ requestId: "req-status" })).rejects.toThrow(
      "Model API response requestId mismatch",
    );
  });

  it("非法 timeout 抛错", async () => {
    const client = new ModelApiRpcClient(
      vi.fn(async () => statusPayload),
      () => true,
    );
    await expect(client.getModelApiStatus({ timeout: -1 })).rejects.toThrow();
  });
});
