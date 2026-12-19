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

  it("getModelApiConfig 与 saveModelApiConfig 通过 RPC 读写配置", async () => {
    const config = {
      enabled: true,
      provider: "claude",
      grants: [{ alias: "default", model: "claude-sonnet-4-5" }],
      maxBodyBytes: 1_000_000,
      maxConcurrency: 4,
      defaultDeadlineMs: 30_000,
      clientTokenSet: true,
      providerSupported: true,
    };
    const sendRequest = vi.fn(async ({ message }: { message: { type: string } }) => {
      if (message.type === "modelApi.config.get.request") return { requestId: "req-get", config };
      return { requestId: "req-save", config, error: null };
    });
    const client = new ModelApiRpcClient(sendRequest, () => true);
    await expect(client.getModelApiConfig({ requestId: "req-get" })).resolves.toEqual({
      requestId: "req-get",
      config,
    });
    const editable = {
      enabled: false,
      provider: "codex",
      grants: [{ alias: "default", model: "gpt-5-codex" }],
      maxBodyBytes: 1_000_000,
      maxConcurrency: 4,
      defaultDeadlineMs: 30_000,
    };
    await expect(
      client.saveModelApiConfig(editable, "  new-token  ", { requestId: "req-save" }),
    ).resolves.toEqual({ requestId: "req-save", config, error: null });
    expect(sendRequest.mock.calls[1]?.[0].message).toEqual({
      type: "modelApi.config.save.request",
      requestId: "req-save",
      config: editable,
      clientToken: "new-token",
    });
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
