import { expect, it, vi } from "vitest";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

it("routes workbench actions through FeatureRpcRequest with correlation and cancellation", async () => {
  const result = { requestId: "r", configs: [], error: null };
  const request = vi.fn<FeatureRpcRequest>().mockResolvedValue(result);
  const client = new DaemonResourceRpcClient(request);
  const controller = new AbortController();
  const action = { op: "list" as const, accountId: "account" };
  expect(
    await client.manageLarkWorkbench(action, {
      requestId: "r",
      timeout: 12345,
      signal: controller.signal,
    }),
  ).toEqual(result);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    requestId: "r",
    message: { type: "channel.lark.workbench.manage.request", action },
    responseType: "channel.lark.workbench.manage.response",
    timeout: 12345,
    signal: controller.signal,
  });
});

it("does not automatically retry an unknown personal send result", async () => {
  const result = {
    requestId: "r",
    receipt: {
      accountId: "a",
      chatId: "123",
      clientRequestId: "client-1",
      state: "unknown",
    },
    error: null,
  };
  const request = vi.fn<FeatureRpcRequest>().mockResolvedValue(result);
  const client = new DaemonResourceRpcClient(request);
  expect(
    await client.manageLarkWorkbench({
      op: "send",
      accountId: "a",
      chatId: "123",
      text: "hello",
      clientRequestId: "client-1",
    }),
  ).toEqual(result);
  expect(request).toHaveBeenCalledTimes(1);
});
