// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createMutableDaemonConfig } from "@/test-utils/mutable-daemon-config";
import { HostSecurityPage } from "./host-security-page";

const mocks = vi.hoisted(() => ({
  patch: vi.fn(async () => {}),
  config: null as unknown,
  httpsCaptureSupported: false,
  httpsControlSupported: false,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children: React.ReactNode; onPress(): void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: (props: {
    value: boolean;
    disabled?: boolean;
    accessibilityLabel?: string;
    onValueChange(value: boolean): void;
  }) => {
    const { onValueChange } = props;
    const onChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onValueChange(event.currentTarget.checked),
      [onValueChange],
    );
    return (
      <input
        type="checkbox"
        aria-label={props.accessibilityLabel}
        checked={props.value}
        disabled={props.disabled}
        onChange={onChange}
      />
    );
  },
}));
vi.mock("@/components/settings/headings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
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
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "securityRequestHistory" ||
    (feature === "projectHttpsPathCapture" && mocks.httpsCaptureSupported) ||
    (feature === "projectHttpsControlLevel" && mocks.httpsControlSupported),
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
  mocks.patch.mockClear();
  mocks.httpsCaptureSupported = false;
  mocks.httpsControlSupported = false;
  vi.unstubAllGlobals();
});

it("saves HTTPS capture without enabling blacklist and whitelist enforcement", async () => {
  vi.stubGlobal("React", React);
  mocks.httpsCaptureSupported = true;
  mocks.config = createMutableDaemonConfig({ externalProxy: { enabled: false, rules: [] } });
  render(<HostSecurityPage serverId="host" />);
  fireEvent.click(await screen.findByLabelText("采集 HTTPS 路径"));
  fireEvent.click(screen.getByText("保存安全策略"));
  await waitFor(() =>
    expect(mocks.patch).toHaveBeenCalledWith(
      expect.objectContaining({
        externalProxy: { enabled: false, captureHttpsPaths: true, rules: [] },
      }),
    ),
  );
});

it("defaults to weak HTTPS control and saves strong without changing capture or enforcement", async () => {
  vi.stubGlobal("React", React);
  mocks.httpsControlSupported = true;
  mocks.config = createMutableDaemonConfig({ externalProxy: { enabled: false, rules: [] } });
  render(<HostSecurityPage serverId="host" />);
  expect(await screen.findByText("HTTPS 管控级别：弱管控")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("启用 HTTPS 强管控"));
  expect(screen.getByText("HTTPS 管控级别：强管控")).toBeTruthy();
  fireEvent.click(screen.getByText("保存安全策略"));
  await waitFor(() =>
    expect(mocks.patch).toHaveBeenCalledWith(
      expect.objectContaining({
        externalProxy: { enabled: false, httpsControlLevel: "strong", rules: [] },
      }),
    ),
  );
});

it("shows history without isolation capability and saves history-based rules with enforcement off", async () => {
  vi.stubGlobal("React", React);
  mocks.config = createMutableDaemonConfig({ externalProxy: { enabled: false, rules: [] } });
  render(<HostSecurityPage serverId="host" />);
  expect(screen.queryByLabelText("采集 HTTPS 路径")).toBeNull();
  expect(screen.queryByLabelText("启用 HTTPS 强管控")).toBeNull();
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
