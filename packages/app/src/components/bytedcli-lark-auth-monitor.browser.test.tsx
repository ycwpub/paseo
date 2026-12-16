import { act, cleanup, render } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BytedcliLarkAuthMonitor } from "./bytedcli-lark-auth-monitor";

// Keep the Host RPC boundary controlled; exercise the real dialog and browser buttons.
const host = vi.hoisted(() => ({
  getBytedcliLarkAuthStatus: vi.fn(),
  startBytedcliLarkAuthorization: vi.fn(),
  verifyBytedcliLarkAuthorization: vi.fn(),
  isCurrent: () => true,
  openExternalUrl: vi.fn(),
}));
vi.mock("@/hooks/use-host-authorization-connection", () => ({
  useHostAuthorizationConnection: () => ({
    client: host,
    connected: true,
    isCurrent: host.isCurrent,
  }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: host.openExternalUrl }));

beforeEach(async () => {
  await page.viewport(360, 800);
  vi.resetAllMocks();
  host.getBytedcliLarkAuthStatus.mockResolvedValue({
    error: null,
    status: { loggedIn: false, state: "needs_authorization" },
  });
  host.startBytedcliLarkAuthorization.mockResolvedValue({
    error: null,
    authorizationUrl: "https://accounts.feishu.cn/device/original",
  });
});
afterEach(cleanup);

test("keeps all authorization actions inside a narrow viewport", async () => {
  render(<BytedcliLarkAuthMonitor serverId="test-host" />);
  await expect.element(page.getByRole("button", { name: "生成新的授权链接" })).toBeVisible();
  for (const name of ["稍后处理", "生成新的授权链接", "打开授权链接", "已授权，校验"]) {
    const bounds = page.getByRole("button", { name }).element().getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
  }
});

test("shows a denied authorization, regenerates the link and completes verification", async () => {
  let finishVerification!: (value: unknown) => void;
  host.verifyBytedcliLarkAuthorization.mockReturnValueOnce(
    new Promise((resolve) => {
      finishVerification = resolve;
    }),
  );
  render(<BytedcliLarkAuthMonitor serverId="test-host" />);
  await expect.element(page.getByRole("button", { name: "打开授权链接" })).toBeVisible();
  await page.getByRole("button", { name: "打开授权链接" }).click();
  expect(host.openExternalUrl).toHaveBeenCalledWith("https://accounts.feishu.cn/device/original");
  await page.getByRole("button", { name: "已授权，校验" }).click();
  await expect.element(page.getByRole("button", { name: "正在校验…" })).toBeDisabled();
  const deniedMessage =
    "飞书拒绝了本次授权。若页面提示企业禁止授权，请联系管理员；处理后生成新的授权链接。";
  await act(async () => finishVerification({ error: deniedMessage, status: null }));
  await expect.element(page.getByText(deniedMessage)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "已授权，校验" })).toBeEnabled();
  await page.screenshot({ path: "/tmp/bytedcli-lark-auth-denied.png" });
  host.startBytedcliLarkAuthorization.mockResolvedValueOnce({
    error: null,
    authorizationUrl: "https://accounts.feishu.cn/device/new",
  });
  await page.getByRole("button", { name: "生成新的授权链接" }).click();
  await expect.element(page.getByText("https://accounts.feishu.cn/device/new")).toBeVisible();
  await expect.element(page.getByText(deniedMessage)).not.toBeInTheDocument();
  host.verifyBytedcliLarkAuthorization.mockResolvedValueOnce({
    error: null,
    status: { loggedIn: true, state: "ready" },
  });
  await page.getByRole("button", { name: "已授权，校验" }).click();
  await expect.element(page.getByTestId("authorization-notice-dialog")).not.toBeInTheDocument();
});

test("clears the pending notice when link regeneration returns an already logged-in result", async () => {
  render(<BytedcliLarkAuthMonitor serverId="test-host" />);
  await expect.element(page.getByRole("button", { name: "生成新的授权链接" })).toBeVisible();
  host.startBytedcliLarkAuthorization.mockResolvedValueOnce({
    error: null,
    status: { loggedIn: true, state: "ready" },
    authorizationUrl: null,
  });
  await page.getByRole("button", { name: "生成新的授权链接" }).click();
  await expect.element(page.getByTestId("authorization-notice-dialog")).not.toBeInTheDocument();
});
