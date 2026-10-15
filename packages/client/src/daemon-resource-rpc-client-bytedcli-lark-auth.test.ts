import { describe, expect, it, vi } from "vitest";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";

describe("DaemonResourceRpcClient bytedcli Lark auth", () => {
  it("sends status, start, and verify requests through correlated daemon RPCs", async () => {
    const sendRequest = vi.fn(async ({ responseType }: { responseType: string }) => ({
      requestId: responseType,
      status: null,
      authorizationUrl: null,
      error: null,
    }));
    const client = new DaemonResourceRpcClient(sendRequest);

    await client.getBytedcliLarkAuthStatus({ requestId: "status-1" });
    await client.startBytedcliLarkAuthorization({ requestId: "start-1" });
    await client.verifyBytedcliLarkAuthorization({ requestId: "verify-1" });

    expect(sendRequest.mock.calls.map(([request]) => request)).toEqual([
      {
        requestId: "status-1",
        message: { type: "daemon.bytedcli_lark_auth.status.request" },
        responseType: "daemon.bytedcli_lark_auth.status.response",
      },
      {
        requestId: "start-1",
        message: { type: "daemon.bytedcli_lark_auth.start.request" },
        responseType: "daemon.bytedcli_lark_auth.start.response",
      },
      {
        requestId: "verify-1",
        message: { type: "daemon.bytedcli_lark_auth.verify.request" },
        responseType: "daemon.bytedcli_lark_auth.verify.response",
      },
    ]);
  });
});
