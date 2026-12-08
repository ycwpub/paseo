import { describe, expect, it, vi } from "vitest";
import { ExecutionProfileRpcClient } from "./execution-profile-rpc-client.js";

const getPayload = { requestId: "req-get", zeroInjection: false };
const setPayload = { requestId: "req-set", zeroInjection: true };

describe("ExecutionProfileRpcClient", () => {
  it("capability 不支持时抛错且不发送请求", async () => {
    const sendRequest = vi.fn();
    const client = new ExecutionProfileRpcClient(sendRequest, () => false);
    await expect(client.getExecutionProfile()).rejects.toThrow(
      "Daemon does not support executionProfile",
    );
    await expect(client.setExecutionProfile(true)).rejects.toThrow(
      "Daemon does not support executionProfile",
    );
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("getExecutionProfile 返回 zeroInjection payload", async () => {
    const client = new ExecutionProfileRpcClient(
      vi.fn(async () => getPayload),
      () => true,
    );
    await expect(client.getExecutionProfile({ requestId: "req-get" })).resolves.toEqual(getPayload);
  });

  it("setExecutionProfile 返回保存后的 zeroInjection payload", async () => {
    const client = new ExecutionProfileRpcClient(
      vi.fn(async () => setPayload),
      () => true,
    );
    await expect(client.setExecutionProfile(true, { requestId: "req-set" })).resolves.toEqual(
      setPayload,
    );
  });

  it("requestId 不匹配时抛错", async () => {
    const client = new ExecutionProfileRpcClient(
      vi.fn(async () => ({ ...getPayload, requestId: "wrong" })),
      () => true,
    );
    await expect(client.getExecutionProfile({ requestId: "req-get" })).rejects.toThrow(
      "执行配置响应 requestId 不匹配",
    );
  });

  it("非法 timeout 抛错", async () => {
    const client = new ExecutionProfileRpcClient(
      vi.fn(async () => getPayload),
      () => true,
    );
    await expect(client.getExecutionProfile({ timeout: -1 })).rejects.toThrow();
  });
});
