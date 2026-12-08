import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UsageScreen } from "./usage-screen";
import { budgetView, usageReport } from "./usage-fixtures";

const runtime = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => runtime.snapshot,
  getHostRuntimeStore: () => ({ getSnapshot: () => runtime.snapshot }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: vi.fn(async () => true) }));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { TextInput } = await import("react-native");
  return { AdaptiveTextInput: TextInput };
});
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([390, 640, 1200])(
  "mounted controls remain usable at %i pixels, without horizontal overflow",
  async (width) => {
    await page.viewport(width, 844);
    const state = { status: "connected" };
    const client = {
      getConnectionState: () => state,
      queryUsage: vi.fn(async (_query: unknown) => ({ report: usageReport("browser") })),
      getUsageBudget: async () => ({ budget: budgetView() }),
      setUsageBudget: vi.fn(async () => ({ budget: budgetView() })),
      clearUsageBudget: async () => ({ budget: { ...budgetView(), config: null } }),
      listUsageBudgetAlerts: async () => ({ alerts: [] }),
      claimUsageBudgetAlert: vi.fn(),
      completeUsageBudgetAlert: vi.fn(),
    };
    runtime.snapshot = {
      client,
      activeConnectionId: "browser",
      connectionEpoch: 1,
      clientGeneration: 1,
      connectionStatus: "online",
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <UsageScreen serverId="browser" />
      </QueryClientProvider>,
    );
    await screen.findByText("browser");
    for (const key of [
      "from",
      "to",
      "provider",
      "model",
      "botId",
      "userId",
      "workspaceId",
      "agentId",
      "sessionId",
      "groupBy",
      "rankBy",
      "rankLimit",
      "amountUsd",
      "thresholds",
    ]) {
      const rect = screen.getByTestId(`usage-${key}`).getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(100);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(width);
    }
    await page.getByRole("textbox", { name: "模型", exact: true }).fill("actual-model");
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await waitFor(() =>
      expect(client.queryUsage.mock.lastCall?.[0]).toMatchObject({ model: "actual-model" }),
    );
    await page.getByRole("textbox", { name: "月度预算 USD", exact: true }).fill("25");
    await page.getByRole("button", { name: "保存预算", exact: true }).click();
    await screen.findByText("预算已保存");
    expect(client.setUsageBudget).toHaveBeenCalledWith({ amountUsd: 25, thresholds: [80, 100] });
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    expect(client.claimUsageBudgetAlert).not.toHaveBeenCalled();
    await page.screenshot({ path: `/tmp/paseo-botmux-u3-ui-${width}.png`, fullPage: true });
  },
);
