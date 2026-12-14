import { expect, it, vi } from "vitest";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";

it("forwards start, poll, cancellation and legacy scan options through correlated RPCs", async () => {
  const send = vi.fn(async () => ({
    tasks: [],
    enabledModeCount: 1,
    groupScanCount: 0,
    privateScanCount: 1,
    error: null,
  }));
  const client = new DaemonResourceRpcClient(send);
  const scanRange = {
    lookbackMinutes: 360,
    excludeRecentMinutes: 350,
    targets: [{ chatId: "7234567890123456789", kind: "private" as const }],
  };
  await client.scanLarkSubstituteTasks({
    modeId: "mode",
    scanRange,
    background: true,
    requestId: "start",
  });
  await client.scanLarkSubstituteTasks({ modeId: "mode", jobId: "job", requestId: "poll" });
  await client.scanLarkSubstituteTasks({
    modeId: "mode",
    jobId: "job",
    cancel: true,
    requestId: "cancel",
  });
  await client.scanLarkSubstituteTasks("legacy");
  expect(send.mock.calls).toEqual([
    [
      {
        requestId: "start",
        message: {
          type: "channel.lark.substitute_task.scan.request",
          modeId: "mode",
          scanRange,
          background: true,
        },
        responseType: "channel.lark.substitute_task.scan.response",
      },
    ],
    [
      {
        requestId: "poll",
        message: {
          type: "channel.lark.substitute_task.scan.request",
          modeId: "mode",
          jobId: "job",
        },
        responseType: "channel.lark.substitute_task.scan.response",
      },
    ],
    [
      {
        requestId: "cancel",
        message: {
          type: "channel.lark.substitute_task.scan.request",
          modeId: "mode",
          jobId: "job",
          cancel: true,
        },
        responseType: "channel.lark.substitute_task.scan.response",
      },
    ],
    [
      {
        requestId: "legacy",
        message: { type: "channel.lark.substitute_task.scan.request" },
        responseType: "channel.lark.substitute_task.scan.response",
      },
    ],
  ]);
});
