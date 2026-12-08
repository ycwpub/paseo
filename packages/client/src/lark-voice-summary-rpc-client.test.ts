import { describe, expect, it, vi } from "vitest";
import { LarkVoiceSummaryRpcClient } from "./lark-voice-summary-rpc-client.js";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";

describe("LarkVoiceSummaryRpcClient", () => {
  it("uses the existing request port with paired response types and no caller identity", async () => {
    const send = vi.fn(async () => ({ requestId: "id", jobs: [], job: null, error: null }));
    const client = new LarkVoiceSummaryRpcClient(send);
    const controller = new AbortController();
    await client.list({ requestId: "list", limit: 3, signal: controller.signal });
    await client.get("action", { requestId: "get" });
    await client.cancel("action", { requestId: "cancel" });
    expect(send.mock.calls).toEqual([
      [
        {
          requestId: "list",
          signal: controller.signal,
          message: { type: "channel.lark.voice_summary.list.request", limit: 3 },
          responseType: "channel.lark.voice_summary.list.response",
        },
      ],
      [
        {
          requestId: "get",
          signal: undefined,
          message: { type: "channel.lark.voice_summary.get.request", actionId: "action" },
          responseType: "channel.lark.voice_summary.get.response",
        },
      ],
      [
        {
          requestId: "cancel",
          signal: undefined,
          message: { type: "channel.lark.voice_summary.cancel.request", actionId: "action" },
          responseType: "channel.lark.voice_summary.cancel.response",
        },
      ],
    ]);
  });
  it("keeps RPC error facts and connection rejection instead of fabricating cancellation", async () => {
    const send = vi.fn(async () => ({
      requestId: "id",
      job: null,
      error: "not_found_or_forbidden",
    }));
    const client = new LarkVoiceSummaryRpcClient(send);
    expect(await client.cancel("action")).toEqual({
      requestId: "id",
      job: null,
      error: "not_found_or_forbidden",
    });
    send.mockRejectedValueOnce(new Error("disconnected"));
    await expect(client.get("action")).rejects.toThrow("disconnected");
  });
  it("is exposed by the existing resource RPC client", async () => {
    const send = vi.fn(async () => ({ requestId: "id", jobs: [], error: null }));
    const client = new DaemonResourceRpcClient(send);
    await client.listLarkVoiceSummaries({ requestId: "id" });
    expect(send).toHaveBeenCalledWith({
      requestId: "id",
      signal: undefined,
      message: { type: "channel.lark.voice_summary.list.request" },
      responseType: "channel.lark.voice_summary.list.response",
    });
  });
});
