import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SystemProcessPanel } from "./system-panel";
import type { SystemInspection } from "@getpaseo/protocol/system-processes";

const confirmation = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: confirmation }));
const data: SystemInspection = {
  checkedAt: "2026-12-15T00:00:00Z",
  portError: null,
  processes: [
    {
      pid: 12345,
      parentPid: 12,
      uid: 501,
      user: "tester",
      application: "node",
      command: "node server.js",
      startedAt: "2026-12-15T00:00:00Z",
      cpuPercent: 2.3,
      memoryBytes: 10485760,
      state: "S",
      identityToken: "a".repeat(64),
      canKill: true,
      protectedReason: null,
    },
  ],
  ports: [{ pid: 12345, application: "node", address: "127.0.0.1", port: 18793, protocol: "TCP" }],
};
const protectedData = {
  ...data,
  portError: "端口读取失败",
  processes: [{ ...data.processes[0]!, canKill: false, protectedReason: "受保护的进程" }],
};
const many = {
  ...data,
  processes: Array.from({ length: 51 }, (_, index) => ({
    ...data.processes[0]!,
    pid: 10000 + index,
  })),
};
const portWithoutProcess = {
  ...data,
  processes: [],
  ports: [{ ...data.ports[0]!, application: "外部应用" }],
};
const classifiedData: SystemInspection = {
  ...data,
  processes: [
    { ...data.processes[0]!, system: false },
    {
      ...data.processes[0]!,
      pid: 1,
      parentPid: 0,
      uid: 0,
      user: "root",
      application: "launchd",
      command: "/sbin/launchd",
      system: true,
      canKill: false,
      protectedReason: "受保护的系统或 Paseo 进程",
    },
  ],
  ports: [
    { ...data.ports[0]!, system: false },
    { pid: 1, application: "launchd", protocol: "TCP", address: "0.0.0.0", port: 22, system: true },
  ],
};
const failedRefreshData: SystemInspection = {
  ...data,
  processes: [],
  ports: [],
  processError: "信号已发送，但进程刷新失败，请手动刷新",
  killResult: { pid: 12345, signal: "SIGTERM" },
};
afterEach(() => {
  cleanup();
  confirmation.mockReset().mockResolvedValue(true);
});
async function click(id: string) {
  await act(async () => {
    await page.getByTestId(id).click();
  });
}

it("shows process details and filters processes by bound port", async () => {
  render(<SystemProcessPanel data={data} busy={false} error={null} onAction={vi.fn()} />);
  expect(screen.getByText("node server.js")).toBeTruthy();
  await act(async () => {
    await page.getByTestId("system-search").fill("18793");
  });
  expect(screen.getByTestId("system-row-12345")).toBeTruthy();
  await act(async () => {
    await page.getByTestId("system-search").fill("missing");
  });
  expect(screen.queryByTestId("system-row-12345")).toBeNull();
});
it("maps listening ports to a process and sends a confirmed identity-bound kill", async () => {
  const action = vi.fn().mockResolvedValue(undefined);
  render(<SystemProcessPanel data={data} busy={false} error={null} onAction={action} />);
  await click("system-view-ports");
  expect(screen.getByText("TCP · 127.0.0.1:18793")).toBeTruthy();
  await click("system-kill-12345-0");
  expect(confirmation).toHaveBeenCalledWith(
    expect.objectContaining({ destructive: true, message: expect.stringContaining("12345") }),
  );
  expect(action).toHaveBeenCalledWith({
    type: "system-kill",
    pid: 12345,
    identityToken: "a".repeat(64),
    signal: "SIGKILL",
  });
});
it("does not signal when confirmation is cancelled", async () => {
  confirmation.mockResolvedValue(false);
  const action = vi.fn();
  render(<SystemProcessPanel data={data} busy={false} error={null} onAction={action} />);
  await click("system-stop-12345-0");
  expect(action).not.toHaveBeenCalled();
});
it("keeps port application information when its process details are unavailable", async () => {
  render(
    <SystemProcessPanel data={portWithoutProcess} busy={false} error={null} onAction={vi.fn()} />,
  );
  await click("system-view-ports");
  await act(async () => {
    await page.getByTestId("system-search").fill("外部应用");
  });
  expect(screen.getByText("外部应用 · PID 12345")).toBeTruthy();
  expect(screen.getByText("TCP · 127.0.0.1:18793")).toBeTruthy();
});
it("shows signal success separately from a failed status refresh", () => {
  render(
    <SystemProcessPanel data={failedRefreshData} busy={false} error={null} onAction={vi.fn()} />,
  );
  expect(screen.getByText("信号已发送，但进程刷新失败，请手动刷新")).toBeTruthy();
  expect(screen.getByText(/已向 PID 12345 发送 SIGTERM/)).toBeTruthy();
  expect(screen.queryByText("没有匹配的进程。")).toBeNull();
});
it("disables protected processes and displays port inspection errors", () => {
  render(<SystemProcessPanel data={protectedData} busy={false} error={null} onAction={vi.fn()} />);
  expect(screen.getByText("端口读取失败")).toBeTruthy();
  expect(screen.getByTestId("system-kill-12345-0").getAttribute("aria-disabled")).toBe("true");
});

it("refreshes the system list and surfaces failed termination without claiming success", async () => {
  const action = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("进程身份已变化"));
  render(<SystemProcessPanel data={data} busy={false} error={null} onAction={action} />);
  await click("system-refresh");
  expect(action).toHaveBeenCalledWith({ type: "system-list" });
  await click("system-stop-12345-0");
  await waitFor(() => expect(screen.getByText("进程身份已变化")).toBeTruthy());
});

it("filters processes and ports by built-in vs non-built-in classification", async () => {
  render(<SystemProcessPanel data={classifiedData} busy={false} error={null} onAction={vi.fn()} />);
  expect(screen.getByTestId("system-row-12345")).toBeTruthy();
  expect(screen.getByTestId("system-row-1")).toBeTruthy();
  expect(screen.getByText(/系统自带 · 用户 root/)).toBeTruthy();
  await click("system-class-system");
  expect(screen.getByTestId("system-row-1")).toBeTruthy();
  expect(screen.queryByTestId("system-row-12345")).toBeNull();
  await click("system-view-ports");
  expect(screen.getByText("TCP · 0.0.0.0:22")).toBeTruthy();
  expect(screen.queryByText("TCP · 127.0.0.1:18793")).toBeNull();
  await click("system-class-user");
  expect(screen.queryByText("TCP · 0.0.0.0:22")).toBeNull();
  expect(screen.getByText("TCP · 127.0.0.1:18793")).toBeTruthy();
  await click("system-class-all");
  expect(screen.getByText("TCP · 0.0.0.0:22")).toBeTruthy();
  expect(screen.getByText("TCP · 127.0.0.1:18793")).toBeTruthy();
  await act(async () => {
    await page.getByTestId("system-search").fill("missing");
  });
  expect(screen.getByText("没有匹配的端口。")).toBeTruthy();
});

it("shows only 50 processes at a time and disables actions while a request is active", async () => {
  render(<SystemProcessPanel data={many} busy={true} error={null} onAction={vi.fn()} />);
  expect(screen.getAllByTestId(/^system-row-/)).toHaveLength(50);
  expect(screen.getByTestId("system-kill-10000-0").getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    await page.getByRole("button", { name: "下一页" }).click();
  });
  expect(screen.getAllByTestId(/^system-row-/)).toHaveLength(1);
  expect(screen.getByTestId("system-row-10050")).toBeTruthy();
});

it.each([390, 1100])(
  "keeps process and port controls within a %d pixel viewport",
  async (width) => {
    await page.viewport(width, 1100);
    render(<SystemProcessPanel data={data} busy={false} error={null} onAction={vi.fn()} />);
    for (const id of [
      "system-search",
      "system-refresh",
      "system-kill-12345-0",
      "system-class-all",
      "system-class-system",
      "system-class-user",
    ]) {
      const rect = screen.getByTestId(id).getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.right).toBeLessThanOrEqual(width);
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `/Users/bytedance/.cache/paseo-process-management-20261215/system-page-${width}.png`,
      fullPage: true,
    });
  },
);
