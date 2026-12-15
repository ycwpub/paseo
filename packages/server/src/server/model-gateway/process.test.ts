import { beforeEach, expect, it, vi } from "vitest";
import {
  gatewayProcessAction,
  gatewayProcessSnapshot,
  MODEL_GATEWAY_PROCESS_ID,
} from "./process.js";
const fixture = vi.hoisted(() => ({ manage: vi.fn(), status: vi.fn() }));
vi.mock("../persisted-config.js", () => ({
  loadPersistedConfigAsync: async () => ({ daemon: { arkConnections: {} } }),
}));
vi.mock("./service.js", () => ({ getModelGatewayService: () => fixture }));
beforeEach(() => {
  vi.resetAllMocks();
});
it("lists the independently managed service without creating a second process owner", async () => {
  fixture.status.mockResolvedValue({
    stage: "ready",
    port: 4600,
    providerIds: [],
    directory: "/independent",
    running: true,
  });
  const result = await gatewayProcessSnapshot("/paseo");
  expect(result[0]).toMatchObject({
    id: MODEL_GATEWAY_PROCESS_ID,
    status: "running",
    config: { executable: "/independent/venv/bin/python" },
  });
  expect(fixture.manage).not.toHaveBeenCalled();
});
it("delegates start/stop/restart and refuses removal from generic process management", async () => {
  await gatewayProcessAction("/paseo", { type: "stop", id: MODEL_GATEWAY_PROCESS_ID });
  expect(fixture.manage).toHaveBeenCalledWith({ type: "stop" });
  await expect(
    gatewayProcessAction("/paseo", { type: "remove", id: MODEL_GATEWAY_PROCESS_ID }),
  ).rejects.toThrow("模型提供方");
  expect(fixture.manage).toHaveBeenCalledTimes(1);
});
it("does not intercept other processes", async () => {
  expect(await gatewayProcessAction("/paseo", { type: "start", id: "my-process" })).toBeUndefined();
});
