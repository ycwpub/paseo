import { expect, test, vi } from "vitest";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";

test.each(["archiveProject", "restoreProject"] as const)(
  "%s returns its response",
  async (method) => {
    const payload = {
      projectId: "p",
      requestId: "r",
      accepted: true,
      workspaceIds: ["w"],
      error: null,
    };
    const send = vi.fn(async () => payload);
    const client = new DaemonResourceRpcClient(send);
    expect(await client[method]("p", "r")).toEqual(payload);
    const operation = method === "archiveProject" ? "archive" : "restore";
    expect(send).toHaveBeenCalledWith({
      requestId: "r",
      message: { type: `project.${operation}.request`, projectId: "p" },
      responseType: `project.${operation}.response`,
    });
  },
);

test.each(["archiveProject", "restoreProject"] as const)(
  "%s throws on rejection",
  async (method) => {
    const client = new DaemonResourceRpcClient(async () => ({
      accepted: false,
      error: "rejected",
    }));
    await expect(client[method]("p")).rejects.toThrow("rejected");
  },
);
