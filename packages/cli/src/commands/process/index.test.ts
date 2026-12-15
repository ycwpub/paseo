import { expect, it, vi } from "vitest";
import { createProcessCommand, runProcessCommand } from "./index.js";

vi.mock("../../utils/client.js", () => ({ connectToDaemon: vi.fn() }));
vi.mock("../../utils/daemon-target.js", () => ({ selectDaemonTarget: vi.fn() }));
vi.mock("@getpaseo/client", async () => {
  const { manageProcess } = await import("../../../../client/src/process-management-client.js");
  return { manageProcess };
});

it("exposes required commands and closes clients after capability rejection and server failure", async () => {
  expect(createProcessCommand().commands.map((command) => command.name())).toEqual([
    "ls",
    "start",
    "stop",
    "restart",
    "logs",
  ]);
  let closes = 0;
  const client = {
    close: async () => {
      closes++;
    },
    getLastServerInfoMessage: () => ({ features: { processManagement: false } }),
    requestProcessManagement: async () => ({
      requestId: "r",
      result: null,
      error: "Port conflict",
    }),
  };
  await expect(
    runProcessCommand(
      { daemonTarget: { kind: "instance", home: "/tmp/test" } } as never,
      { type: "list" },
      async () => client,
    ),
  ).rejects.toMatchObject({ code: "DAEMON_UPDATE_REQUIRED" });
  client.getLastServerInfoMessage = () => ({ features: { processManagement: true } });
  await expect(
    runProcessCommand(
      { daemonTarget: { kind: "instance", home: "/tmp/test" } } as never,
      { type: "start", id: "http" },
      async () => client,
    ),
  ).rejects.toThrow("Port conflict");
  expect(closes).toBe(2);
});
