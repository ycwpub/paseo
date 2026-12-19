import { beforeEach, expect, it, vi } from "vitest";
import {
  aggregatorProcessAction,
  aggregatorProcessSnapshot,
  MODEL_AGGREGATOR_PROCESS_ID,
} from "./process.js";

const fixture = vi.hoisted(() => ({
  manage: vi.fn(),
  status: vi.fn(),
  loadConfig: vi.fn(),
}));
vi.mock("./service.js", () => ({ getModelAggregatorService: () => fixture }));
vi.mock("./store.js", () => ({ loadAggregatorConfig: () => fixture.loadConfig() }));

beforeEach(() => {
  vi.resetAllMocks();
  fixture.loadConfig.mockResolvedValue({
    version: 1,
    name: "Paseo 聚合代理",
    host: "127.0.0.1",
    port: 8791,
    autostart: true,
    targets: [],
    routes: [],
  });
  fixture.status.mockResolvedValue({
    supported: true,
    platform: "darwin",
    directory: "/independent/aggregator",
    installed: true,
    running: true,
    health: true,
    pid: 4321,
    port: 8791,
    host: "127.0.0.1",
    autostart: true,
    nodePath: "/usr/local/bin/node",
  });
});

it("injects the aggregator into process management without creating a second process owner", async () => {
  const result = await aggregatorProcessSnapshot("/paseo");
  expect(result[0]).toMatchObject({
    id: MODEL_AGGREGATOR_PROCESS_ID,
    status: "running",
    pid: 4321,
    portStatus: "listening",
    healthStatus: "healthy",
    config: {
      name: "模型聚合代理",
      port: 8791,
      executable: "/usr/local/bin/node",
      args: ["/independent/aggregator/aggregator-runner.mjs"],
      healthUrl: "http://127.0.0.1:8791/healthz",
    },
  });
  expect(fixture.manage).not.toHaveBeenCalled();
});

it("hides the injected process until an aggregator config exists", async () => {
  fixture.loadConfig.mockResolvedValue(undefined);
  expect(await aggregatorProcessSnapshot("/paseo")).toEqual([]);
  expect(fixture.status).not.toHaveBeenCalled();
});

it("delegates start/stop/restart/logs and refuses config edits and removal", async () => {
  await aggregatorProcessAction("/paseo", { type: "stop", id: MODEL_AGGREGATOR_PROCESS_ID });
  expect(fixture.manage).toHaveBeenCalledWith({ type: "stop" });
  fixture.manage.mockResolvedValueOnce({ logs: "aggregator log line" });
  expect(
    await aggregatorProcessAction("/paseo", {
      type: "logs",
      id: MODEL_AGGREGATOR_PROCESS_ID,
    }),
  ).toMatchObject({ logs: "aggregator log line", cursor: null, events: [] });
  await expect(
    aggregatorProcessAction("/paseo", { type: "remove", id: MODEL_AGGREGATOR_PROCESS_ID }),
  ).rejects.toThrow("模型聚合代理");
  await expect(
    aggregatorProcessAction("/paseo", {
      type: "save",
      config: {
        id: MODEL_AGGREGATOR_PROCESS_ID,
        name: "模型聚合代理",
        command: "独立 Node 登录服务",
        cwd: "/tmp",
        port: 8791,
        autoStart: true,
        autoRestart: true,
        kind: "command",
        startupTimeoutMs: 1000,
        stopTimeoutMs: 1000,
      },
    }),
  ).rejects.toThrow("模型聚合代理页面");
});

it("does not intercept other processes", async () => {
  expect(
    await aggregatorProcessAction("/paseo", { type: "start", id: "my-process" }),
  ).toBeUndefined();
});
