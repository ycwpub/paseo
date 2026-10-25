// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createMutableDaemonConfig } from "@/test-utils/mutable-daemon-config";
import { HostSecurityPage } from "./host-security-page";

const mocks = vi.hoisted(() => ({ patch: vi.fn(async () => {}), config: null as unknown }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children: React.ReactNode; onPress(): void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/screens/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/screens/settings/settings-section", () => ({
  SettingsSection: ({
    children,
    trailing,
  }: {
    children: React.ReactNode;
    trailing: React.ReactNode;
  }) => (
    <div>
      {trailing}
      {children}
    </div>
  ),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: mocks.config, isLoading: false, patchConfig: mocks.patch }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => feature === "securityRequestHistory",
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));
vi.mock("./use-helper-install", () => ({ useHelperInstall: () => ({ canEnableProxy: false }) }));
vi.mock("./network-isolation-card", () => ({ NetworkIsolationCard: () => null }));
vi.mock("@/projects/permissions/project-call-permissions-editor", () => ({
  HttpRuleRow: ({ rule }: { rule: { action: string } }) => <span>{`规则：${rule.action}`}</span>,
}));
vi.mock("@/projects/permissions/project-tool-audit-editor", () => ({
  ProjectToolAuditEditor: () => null,
}));
vi.mock("./security-request-history-links", () => ({
  SecurityRequestHistoryLinks: ({ kind, onOpenTypes }: { kind?: string; onOpenTypes(): void }) =>
    kind === "external_proxy" ? (
      <button type="button" onClick={onOpenTypes}>
        查看代理类型
      </button>
    ) : null,
}));
vi.mock("./security-request-history-page", () => ({ SecurityRequestHistoryPage: () => null }));
vi.mock("./security-request-types-page", () => ({ SecurityRequestTypesPage: () => null }));
vi.mock("./external-proxy-request-types-page", () => ({
  ExternalProxyRequestTypesPage: ({
    onAddRule,
    onBack,
  }: {
    onAddRule(type: unknown): void;
    onBack(): void;
  }) => {
    const add = React.useCallback(
      () =>
        onAddRule({
          rowId: "history-http",
          id: "history-http",
          action: "allow",
          protocols: ["https"],
          hosts: [{ type: "exact", value: "api.example.com" }],
          ports: [443],
          methods: ["GET"],
          path: { type: "exact", value: "/v1" },
        }),
      [onAddRule],
    );
    return (
      <>
        <button type="button" onClick={add}>
          从历史加入白名单
        </button>
        <button type="button" onClick={onBack}>
          返回安全页
        </button>
      </>
    );
  },
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows history without isolation capability and saves history-based rules with enforcement off", async () => {
  vi.stubGlobal("React", React);
  mocks.config = createMutableDaemonConfig({ externalProxy: { enabled: false, rules: [] } });
  render(<HostSecurityPage serverId="host" />);
  fireEvent.click(await screen.findByText("查看代理类型"));
  fireEvent.click(await screen.findByText("从历史加入白名单"));
  fireEvent.click(screen.getByText("返回安全页"));
  expect(screen.getByText("规则：allow")).toBeTruthy();
  fireEvent.click(screen.getByText("保存安全策略"));
  await waitFor(() =>
    expect(mocks.patch).toHaveBeenCalledWith(
      expect.objectContaining({
        externalProxy: {
          enabled: false,
          rules: [
            expect.objectContaining({
              action: "allow",
              hosts: [{ type: "exact", value: "api.example.com" }],
            }),
          ],
        },
      }),
    ),
  );
});
