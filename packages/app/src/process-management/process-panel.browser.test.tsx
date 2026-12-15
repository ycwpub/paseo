import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ProcessManagementPanel } from "./process-panel";
import type {
  ProcessManagementResult,
  ProcessSnapshot,
} from "@getpaseo/protocol/process-management";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("expo-router", () => ({ router: navigation }));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: async () => true }));

const process: ProcessSnapshot = {
  id: "svc-ui",
  config: {
    id: "svc-ui",
    name: "测试服务",
    command: "node server.js",
    cwd: "/tmp",
    port: 18791,
    kind: "command",
    autoStart: false,
    autoRestart: true,
    startupTimeoutMs: 15000,
    stopTimeoutMs: 5000,
  },
  status: "running",
  pid: 12345,
  startedAt: "2026-12-15T00:00:00Z",
  checkedAt: "2026-12-15T00:00:05Z",
  portStatus: "listening",
  healthStatus: "healthy",
  restartCount: 1,
  error: null,
};
const data: ProcessManagementResult = {
  processes: [process],
  capabilities: { autoStart: true, platform: "darwin" },
};
const externalData: ProcessManagementResult = {
  ...data,
  processes: [{ ...process, status: "external" }],
};
const externalKinds = {
  command: externalData,
  ferry: {
    ...externalData,
    processes: [
      {
        ...process,
        status: "external" as const,
        config: { ...process.config, kind: "ferry" as const },
      },
    ],
  },
};
const multipleProcessesData = {
  ...data,
  processes: [
    process,
    { ...process, id: "svc-b", config: { ...process.config, id: "svc-b", name: "服务 B" } },
  ],
};
beforeEach(async () => {
  await page.viewport(1100, 1100);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function click(id: string) {
  await act(async () => {
    await page.getByTestId(id).click();
  });
}
async function fill(id: string, value: string) {
  await act(async () => {
    await page.getByTestId(id).fill(value);
  });
}

it("shows real status and submits start/stop/restart by service id", async () => {
  const action = vi.fn().mockResolvedValue(data);
  render(
    <ProcessManagementPanel
      serverId="host-a"
      data={data}
      busy={null}
      error={null}
      onAction={action}
    />,
  );
  expect(screen.getByText("PID 12345")).toBeTruthy();
  expect(screen.getByText("运行中")).toBeTruthy();
  await click("process-stop-svc-ui");
  expect(action).toHaveBeenCalledWith({ type: "stop", id: "svc-ui" });
  await click("process-restart-svc-ui");
  expect(action).toHaveBeenCalledWith({ type: "restart", id: "svc-ui" });
});

it("renders logs and operation errors at phone width", async () => {
  await page.viewport(390, 1100);
  const action = vi.fn().mockResolvedValue({
    ...data,
    logs: "服务已启动",
    events: [{ at: "2026-12-15T00:00:00Z", type: "start", message: "启动成功" }],
  });
  render(
    <ProcessManagementPanel
      serverId="host-a"
      data={data}
      busy={null}
      error="端口被其他程序占用"
      onAction={action}
    />,
  );
  await click("process-logs-svc-ui");
  await expect.element(page.getByText("服务已启动", { exact: true })).toBeVisible();
  expect(screen.getByText("端口被其他程序占用")).toBeTruthy();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("reads filtered log pages and preserves explicit external removal semantics", async () => {
  const action = vi.fn().mockResolvedValue({
    ...data,
    logs: "next",
    cursor: "page-1",
    eventCursor: "event-page-1",
  });
  render(
    <ProcessManagementPanel
      serverId="host-a"
      data={externalData}
      busy={null}
      error={null}
      onAction={action}
    />,
  );
  expect(screen.getByTestId("process-stop-svc-ui")).toBeTruthy();
  await click("process-logs-svc-ui");
  await click("process-logs-stderr");
  await fill("process-logs-since", "2026-12-15T00:00:00Z");
  await act(async () => {
    await page.getByText("刷新日志", { exact: true }).click();
  });
  expect(action).toHaveBeenLastCalledWith({
    type: "logs",
    id: "svc-ui",
    limit: 200,
    stream: "stderr",
    since: "2026-12-15T00:00:00.000Z",
    cursor: undefined,
  });
  await act(async () => {
    await page.getByText("读取下一页", { exact: true }).click();
  });
  expect(action).toHaveBeenLastCalledWith(
    expect.objectContaining({ cursor: "page-1", stream: "stderr", eventCursor: "event-page-1" }),
  );
});

it("keeps closed log selection closed when an older request finishes", async () => {
  let resolveFirst!: (result: ProcessManagementResult) => void;
  const first = new Promise<ProcessManagementResult>((resolve) => {
    resolveFirst = resolve;
  });
  const action = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockResolvedValue({ ...data, logs: "B 日志" });
  render(
    <ProcessManagementPanel
      serverId="host-a"
      data={multipleProcessesData}
      busy={null}
      error={null}
      onAction={action}
    />,
  );
  await click("process-logs-svc-ui");
  await click("process-logs-svc-b");
  await expect.element(page.getByText("B 日志", { exact: true })).toBeVisible();
  await act(async () => {
    await page.getByText("关闭", { exact: true }).click();
  });
  await act(async () => {
    resolveFirst({ ...data, logs: "A 日志" });
    await first;
  });
  expect(screen.queryByText("运行日志与事件")).toBeNull();
});

it("navigates add and edit to separate host pages without embedding a form", async () => {
  render(
    <ProcessManagementPanel
      serverId="host-a"
      data={data}
      busy={null}
      error={null}
      onAction={vi.fn()}
    />,
  );
  await click("process-add");
  expect(navigation.push).toHaveBeenLastCalledWith("/settings/hosts/host-a/process-editor/new");
  expect(screen.queryByTestId("process-form")).toBeNull();
  await click("process-edit-svc-ui");
  expect(navigation.push).toHaveBeenLastCalledWith("/settings/hosts/host-a/process-editor/svc-ui");
  expect(screen.queryByTestId("process-form")).toBeNull();
});
it.each(["command", "ferry"] as const)(
  "provides direct manual control for external %s",
  async (kind) => {
    const action = vi.fn().mockResolvedValue(data);
    const external = externalKinds[kind];
    render(
      <ProcessManagementPanel
        serverId="host-a"
        data={external}
        busy={null}
        error={null}
        onAction={action}
      />,
    );
    expect(screen.getByText("运行中")).toBeTruthy();
    expect(screen.getByTestId("process-start-svc-ui").getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByTestId("process-takeover-svc-ui")).toBeNull();
    expect(screen.queryByText(/仅观察/)).toBeNull();
    await click("process-stop-svc-ui");
    expect(action).toHaveBeenLastCalledWith({ type: "stop", id: "svc-ui" });
    await click("process-restart-svc-ui");
    expect(action).toHaveBeenLastCalledWith({ type: "restart", id: "svc-ui" });
  },
);
