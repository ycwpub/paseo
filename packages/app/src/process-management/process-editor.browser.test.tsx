import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ProcessManagementResult } from "@getpaseo/protocol/process-management";
import { ProcessEditorScreen } from "./process-editor-screen";

const host = vi.hoisted(() => ({
  data: null as ProcessManagementResult | null,
  connected: true,
  supported: true as boolean | null,
  run: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock("./use-process-management", () => ({
  useProcessManagement: () => ({
    ...host,
    busy: null,
    query: { data: host.data, error: null, refetch: host.refetch },
  }),
}));
const data: ProcessManagementResult = {
  capabilities: { platform: "darwin", autoStart: true },
  processes: [
    {
      id: "svc",
      config: {
        id: "svc",
        name: "测试服务",
        command: "node server.js",
        cwd: "/tmp",
        port: 18791,
        kind: "command",
        autoStart: false,
        autoRestart: false,
        startupTimeoutMs: 15000,
        stopTimeoutMs: 2000,
      },
      status: "stopped",
      pid: null,
      startedAt: null,
      checkedAt: "2026-12-15T00:00:00Z",
      portStatus: "free",
      healthStatus: "unchecked",
      restartCount: 0,
      error: null,
    },
  ],
};
beforeEach(async () => {
  await page.viewport(1100, 1100);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.data = data;
  host.connected = true;
  host.supported = true;
  host.run.mockReset().mockResolvedValue(data);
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
async function fill(id: string, text: string) {
  await act(async () => {
    await page.getByTestId(id).fill(text);
  });
}
function value(id: string) {
  return (screen.getByTestId(id) as HTMLInputElement).value;
}

it.each([390, 1100])(
  "creates on a standalone page at width %s and returns after save",
  async (width) => {
    await page.viewport(width, 1100);
    const done = vi.fn();
    render(<ProcessEditorScreen serverId="a" onDone={done} />);
    expect(screen.queryByTestId("process-management-panel")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(value("process-name")).toBe("");
    await fill("process-name", "新服务");
    await fill("process-command", "npm run start");
    await fill("process-port", "70000");
    expect(screen.getByTestId("process-save").getAttribute("aria-disabled")).toBe("true");
    await fill("process-port", "18792");
    await click("process-save");
    expect(host.run).toHaveBeenCalledExactlyOnceWith({
      type: "save",
      config: expect.objectContaining({
        name: "新服务",
        command: "npm run start",
        port: 18792,
        kind: "command",
        autoStart: false,
      }),
    });
    expect(done).toHaveBeenCalledOnce();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  },
);
it("prefills editing, retains drafts during refresh, and returns on cancel", async () => {
  const done = vi.fn();
  const view = render(<ProcessEditorScreen serverId="a" processId="svc" onDone={done} />);
  expect(value("process-name")).toBe("测试服务");
  await fill("process-name", "草稿");
  host.data = { ...data, processes: [{ ...data.processes[0]!, restartCount: 5 }] };
  view.rerender(<ProcessEditorScreen serverId="a" processId="svc" onDone={done} />);
  expect(value("process-name")).toBe("草稿");
  await click("process-cancel");
  expect(done).toHaveBeenCalledOnce();
  expect(host.run).not.toHaveBeenCalled();
});
it("preserves the draft and stays on the editor after a failed save", async () => {
  host.run.mockRejectedValue(new Error("请先停止服务"));
  const done = vi.fn();
  render(<ProcessEditorScreen serverId="a" processId="svc" onDone={done} />);
  await fill("process-name", "草稿");
  await click("process-save");
  expect(screen.getByRole("alert").textContent).toBe("请先停止服务");
  expect(value("process-name")).toBe("草稿");
  expect(done).not.toHaveBeenCalled();
});
it("isolates hosts and process identifiers even when the saved id is the same", async () => {
  const view = render(<ProcessEditorScreen serverId="a" processId="svc" onDone={vi.fn()} />);
  await fill("process-name", "主机 A 草稿");
  host.data = {
    ...data,
    processes: [
      { ...data.processes[0]!, config: { ...data.processes[0]!.config, name: "主机 B" } },
    ],
  };
  view.rerender(<ProcessEditorScreen serverId="b" processId="svc" onDone={vi.fn()} />);
  expect(value("process-name")).toBe("主机 B");
  view.rerender(<ProcessEditorScreen serverId="b" onDone={vi.fn()} />);
  expect(value("process-name")).toBe("");
});
it("shows a missing configuration with a return action", async () => {
  const done = vi.fn();
  render(<ProcessEditorScreen serverId="a" processId="missing" onDone={done} />);
  expect(screen.getByRole("alert").textContent).toContain("不存在");
  expect(screen.queryByTestId("process-form")).toBeNull();
  await act(async () => {
    await page.getByText("返回进程管理", { exact: true }).click();
  });
  expect(done).toHaveBeenCalledOnce();
});
it("does not navigate an old host when an earlier save finishes", async () => {
  let resolve!: (value: ProcessManagementResult) => void;
  host.run.mockReturnValue(
    new Promise<ProcessManagementResult>((r) => {
      resolve = r;
    }),
  );
  const done = vi.fn();
  const view = render(<ProcessEditorScreen serverId="a" processId="svc" onDone={done} />);
  await click("process-save");
  view.rerender(<ProcessEditorScreen serverId="b" processId="svc" onDone={done} />);
  await act(async () => {
    resolve(data);
  });
  expect(done).not.toHaveBeenCalled();
});
it("preserves Ferry policy capability checks while allowing manual configuration", async () => {
  host.data = {
    ...data,
    processes: [
      {
        ...data.processes[0]!,
        config: { ...data.processes[0]!.config, kind: "ferry", port: 8790 },
      },
    ],
    capabilities: {
      ...data.capabilities,
      ferry: { autoStart: true, autoRestart: false, recoveryPolicy: "原生登录自启" },
    },
  };
  render(<ProcessEditorScreen serverId="a" processId="svc" onDone={vi.fn()} />);
  expect(screen.getByTestId("process-autoStart").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByTestId("process-autoRestart").getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText(/仅观察/)).toBeNull();
  await fill("process-port", "18792");
  expect(screen.getByTestId("process-autoStart").getAttribute("aria-disabled")).not.toBe("true");
});
it("handles disconnected, loading, and unsupported hosts without a stale form", () => {
  host.connected = false;
  const view = render(<ProcessEditorScreen serverId="a" onDone={vi.fn()} />);
  expect(screen.getByText(/主机未连接/)).toBeTruthy();
  host.connected = true;
  host.supported = null;
  view.rerender(<ProcessEditorScreen serverId="a" onDone={vi.fn()} />);
  expect(screen.getByText(/读取主机能力/)).toBeTruthy();
  host.supported = false;
  view.rerender(<ProcessEditorScreen serverId="a" onDone={vi.fn()} />);
  expect(screen.getByText(/不支持进程管理/)).toBeTruthy();
  expect(screen.queryByTestId("process-form")).toBeNull();
});
