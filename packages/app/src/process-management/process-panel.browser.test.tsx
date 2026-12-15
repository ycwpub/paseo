import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ProcessManagementPanel } from "./process-panel";
import type {
  ProcessManagementResult,
  ProcessSnapshot,
} from "@getpaseo/protocol/process-management";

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
const refreshedData: ProcessManagementResult = {
  ...data,
  processes: [{ ...process, restartCount: 2 }],
};
const externalData: ProcessManagementResult = {
  ...data,
  processes: [{ ...process, status: "external" }],
};
const invalidTimestampData = {
  ...data,
  processes: [{ ...process, startedAt: "unparseable host timestamp" }],
};
const legacyFerryData = {
  ...invalidTimestampData,
  processes: [
    {
      ...invalidTimestampData.processes[0]!,
      config: { ...process.config, kind: "ferry" as const, port: 8790 },
    },
  ],
};
const ferryPolicyData = {
  ...legacyFerryData,
  capabilities: {
    ...data.capabilities,
    ferry: { autoStart: true, autoRestart: false, recoveryPolicy: "原生登录自启" },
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
  render(<ProcessManagementPanel data={data} busy={null} error={null} onAction={action} />);
  expect(screen.getByText("PID 12345")).toBeTruthy();
  expect(screen.getByText("运行中")).toBeTruthy();
  await click("process-stop-svc-ui");
  expect(action).toHaveBeenCalledWith({ type: "stop", id: "svc-ui" });
  await click("process-restart-svc-ui");
  expect(action).toHaveBeenCalledWith({ type: "restart", id: "svc-ui" });
});

it("validates fields and saves a newly configured process without starting it", async () => {
  const action = vi.fn().mockResolvedValue(data);
  render(<ProcessManagementPanel data={data} busy={null} error={null} onAction={action} />);
  await click("process-add");
  await fill("process-name", "新服务");
  await fill("process-command", "npm run start");
  await fill("process-port", "70000");
  expect(screen.getByTestId("process-save").getAttribute("aria-disabled")).toBe("true");
  await fill("process-port", "18792");
  await click("process-save");
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      type: "save",
      config: expect.objectContaining({
        name: "新服务",
        command: "npm run start",
        port: 18792,
        autoStart: false,
      }),
    }),
  );
  expect(action.mock.calls.every(([value]) => value.type !== "start")).toBe(true);
});

it("retains editing across status refresh and opens a blank form without a Ferry preset", async () => {
  const action = vi.fn().mockResolvedValue(data);
  const view = render(
    <ProcessManagementPanel data={data} busy={null} error={null} onAction={action} />,
  );
  expect(screen.queryByRole("button", { name: "接入 Ferry" })).toBeNull();
  await click("process-edit-svc-ui");
  await fill("process-name", "尚未保存");
  view.rerender(
    <ProcessManagementPanel data={refreshedData} busy={null} error={null} onAction={action} />,
  );
  expect((screen.getByTestId("process-name") as HTMLInputElement).value).toBe("尚未保存");
  await click("process-cancel");
  await click("process-add");
  for (const field of ["name", "command", "port", "healthUrl"])
    expect((screen.getByTestId(`process-${field}`) as HTMLInputElement).value).toBe("");
  expect(screen.queryByPlaceholderText("Ferry 使用内置状态检查")).toBeNull();
  await fill("process-name", "Ferry");
  await fill("process-command", "ferry start --port 18792");
  await fill("process-port", "18792");
  await click("process-save");
  expect(action).toHaveBeenCalledWith({
    type: "save",
    config: expect.objectContaining({
      name: "Ferry",
      command: "ferry start --port 18792",
      port: 18792,
      kind: "command",
    }),
  });
});

it("renders logs and operation errors at phone width", async () => {
  await page.viewport(390, 1100);
  const action = vi.fn().mockResolvedValue({
    ...data,
    logs: "服务已启动",
    events: [{ at: "2026-12-15T00:00:00Z", type: "start", message: "启动成功" }],
  });
  render(
    <ProcessManagementPanel data={data} busy={null} error="端口被其他程序占用" onAction={action} />,
  );
  await click("process-logs-svc-ui");
  await expect.element(page.getByText("服务已启动", { exact: true })).toBeVisible();
  expect(screen.getByText("端口被其他程序占用")).toBeTruthy();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("preserves capability checks for existing Ferry configurations and hides invalid uptime", async () => {
  const action = vi.fn().mockResolvedValue(data);
  const view = render(
    <ProcessManagementPanel data={legacyFerryData} busy={null} error={null} onAction={action} />,
  );
  expect(screen.queryByText(/NaN/)).toBeNull();
  await click("process-edit-svc-ui");
  expect(screen.getByTestId("process-autoStart").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByTestId("process-autoRestart").getAttribute("aria-disabled")).toBe("true");
  await click("process-cancel");
  view.rerender(
    <ProcessManagementPanel data={ferryPolicyData} busy={null} error={null} onAction={action} />,
  );
  await click("process-edit-svc-ui");
  expect(screen.getByTestId("process-autoStart").getAttribute("aria-disabled")).toBe("true");
  await fill("process-port", "18792");
  expect(screen.getByTestId("process-autoStart").getAttribute("aria-disabled")).not.toBe("true");
  expect(screen.getByTestId("process-autoRestart").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("原生登录自启")).toBeTruthy();
});

it("reads filtered log pages and preserves explicit external removal semantics", async () => {
  const action = vi.fn().mockResolvedValue({
    ...data,
    logs: "next",
    cursor: "page-1",
    eventCursor: "event-page-1",
  });
  render(<ProcessManagementPanel data={externalData} busy={null} error={null} onAction={action} />);
  expect(screen.queryByTestId("process-stop-svc-ui")).toBeNull();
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
