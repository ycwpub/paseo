import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LarkSubstituteModeSchema } from "@getpaseo/protocol/messages";
import { LarkSubstituteTaskListPage } from "./lark-substitute-task-list-page";

const state = vi.hoisted(() => ({
  capable: true,
  client: { scanLarkSubstituteTasks: vi.fn(), listLarkSubstituteTasks: vi.fn() },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature !== "larkPersonalSubstituteScanJobs" || state.capable,
}));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("./lark-task-workspace-action", () => ({ LarkTaskWorkspaceAction: () => null }));
vi.mock("./lark-user-oauth-error-action", () => ({
  LarkUserOAuthErrorAction: () => null,
  isLarkUserOAuthRequiredError: () => false,
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const range = { lookbackMinutes: 360, excludeRecentMinutes: 350 };
const result = (status = "running", processed = 1) => ({
  tasks: [],
  error: null,
  enabledModeCount: 1,
  groupScanCount: 0,
  privateScanCount: 1,
  job: {
    id: "job",
    status,
    stage: "messages",
    processed,
    total: 3,
    elapsedMs: 61000,
    startedAt: "2026-12-13T00:00:00Z",
  },
});
beforeEach(() => {
  state.capable = true;
  state.client.scanLarkSubstituteTasks.mockReset();
  state.client.listLarkSubstituteTasks.mockResolvedValue({ tasks: [], error: null });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});
function mount() {
  const mode = LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "oncall 替身",
    enabled: true,
    botId: "",
    disclosure: {},
    readIdentity: { type: "user", accountId: "account" },
    privateScan: { enabled: true, intervalMinutes: 30, ...range },
    groupScan: { enabled: false, intervalMinutes: 30, ...range },
    target: { kind: "workspace", provider: "claude", cwd: "/tmp", workspaceId: null },
    createdAt: "2026-12-13T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
  });
  container = document.createElement("div");
  container.style.width = "760px";
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <LarkSubstituteTaskListPage serverId="host" mode={mode} />
      </QueryClientProvider>,
    ),
  );
}
test("shows background progress beyond 60 seconds and cancels while a poll is outstanding", async () => {
  state.client.scanLarkSubstituteTasks
    .mockResolvedValueOnce(result())
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue(result("cancelled"));
  mount();
  await page.getByRole("button", { name: "立刻执行一次扫描", exact: true }).click();
  await expect
    .element(page.getByText("正在扫描消息 · 1/3 · 已用 61 秒", { exact: true }))
    .toBeVisible();
  expect(page.getByTestId("lark-substitute-scan-lookback").element()).toHaveProperty(
    "readOnly",
    true,
  );
  await vi.waitFor(() =>
    expect(state.client.scanLarkSubstituteTasks).toHaveBeenCalledWith({
      modeId: "mode",
      jobId: "job",
    }),
  );
  await page.getByRole("button", { name: "取消扫描", exact: true }).click();
  await expect.element(page.getByText("扫描已取消", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "立刻执行一次扫描", exact: true }))
    .toBeEnabled();
  expect(state.client.scanLarkSubstituteTasks).toHaveBeenLastCalledWith({
    modeId: "mode",
    jobId: "job",
    cancel: true,
  });
  expect(page.getByTestId("lark-substitute-scan-lookback").element()).toHaveProperty(
    "readOnly",
    false,
  );
  state.client.scanLarkSubstituteTasks.mockResolvedValue(result("completed", 3));
  await page.getByRole("button", { name: "立刻执行一次扫描", exact: true }).click();
  await expect
    .element(page.getByText("扫描完成：群消息扫描 0 个，私聊扫描 1 个。", { exact: true }))
    .toBeVisible();
});
test("cancels server work on unmount and retains the legacy host scan path", async () => {
  state.client.scanLarkSubstituteTasks.mockResolvedValue(result());
  mount();
  await page.getByRole("button", { name: "立刻执行一次扫描", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "取消扫描", exact: true })).toBeVisible();
  flushSync(() => root?.unmount());
  root = null;
  await vi.waitFor(() =>
    expect(state.client.scanLarkSubstituteTasks).toHaveBeenLastCalledWith({
      modeId: "mode",
      jobId: "job",
      cancel: true,
    }),
  );
  state.capable = false;
  state.client.scanLarkSubstituteTasks.mockReset();
  state.client.scanLarkSubstituteTasks.mockResolvedValue({
    tasks: [],
    error: null,
    enabledModeCount: 1,
    groupScanCount: 0,
    privateScanCount: 1,
  });
  mount();
  await page.getByRole("button", { name: "立刻执行一次扫描", exact: true }).click();
  await expect
    .element(page.getByText("扫描完成：群消息扫描 0 个，私聊扫描 1 个。", { exact: true }))
    .toBeVisible();
  expect(state.client.scanLarkSubstituteTasks).toHaveBeenCalledWith({
    modeId: "mode",
    scanRange: range,
  });
});
