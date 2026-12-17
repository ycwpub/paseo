import { expect, it, vi } from "vitest";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

it("returns a correlated profile with avatars and explicit directory errors without retrying", async () => {
  const result = {
    requestId: "profile",
    error: null,
    profile: {
      accountId: "account",
      userId: "2",
      name: "Person",
      avatarUrl: "https://example.com/avatar.png",
      departmentError: "暂无读取权限",
    },
  };
  const request = vi.fn<FeatureRpcRequest>().mockResolvedValue(result);
  const client = new DaemonResourceRpcClient(request);
  const action = { op: "profile" as const, accountId: "account", userId: "2" };
  expect(await client.manageLarkWorkbench(action, { requestId: "profile" })).toEqual(result);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    requestId: "profile",
    message: { type: "channel.lark.workbench.manage.request", action },
    responseType: "channel.lark.workbench.manage.response",
    timeout: 180000,
    signal: undefined,
  });
});
