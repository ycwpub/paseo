// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProjectCallPermissionsEditor,
  type ProjectCallPermissionsEditorProps,
} from "@/projects/permissions/project-call-permissions-editor";
import {
  projectCallPermissionsToDraft,
  type ProjectHttpPermissionRuleDraft,
  type ProjectToolAuditRuleDraft,
} from "@/projects/permissions/project-call-permissions-model";
import { createMutableDaemonConfig } from "@/test-utils/mutable-daemon-config";
import { HostSecurityPage } from "./host-security-page";
import type { ExternalProxyRequestTypesPageProps } from "./external-proxy-request-types-page";
import type { SecurityRequestHistoryPageProps } from "./security-request-history-page";
import type { SecurityRequestTypesPageProps } from "./security-request-types-page";

const mocks = vi.hoisted(() => ({
  config: null as unknown,
  historySupported: true,
  patch: vi.fn(async () => {}),
  historyProps: null as SecurityRequestHistoryPageProps | null,
  proxyTypesProps: null as ExternalProxyRequestTypesPageProps | null,
  toolTypesProps: null as SecurityRequestTypesPageProps | null,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children: React.ReactNode;
    onPress(): void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({ value }: { value: string }) => <input value={value} readOnly />,
}));
vi.mock("@/components/ui/alert", () => ({ Alert: () => null }));
vi.mock("@/components/settings/headings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({
    children,
    trailing,
    title,
  }: {
    children: React.ReactNode;
    trailing?: React.ReactNode;
    title: string;
  }) => (
    <section aria-label={title}>
      {trailing}
      {children}
    </section>
  ),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: mocks.config, isLoading: false, patchConfig: mocks.patch }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "securityRequestHistory" && mocks.historySupported,
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));
vi.mock("./use-helper-install", () => ({ useHelperInstall: () => ({ canEnableProxy: false }) }));
vi.mock("./network-isolation-card", () => ({ NetworkIsolationCard: () => null }));
vi.mock("@/projects/permissions/project-tool-audit-editor", () => ({
  ProjectToolAuditEditor: () => null,
}));
vi.mock("./security-request-history-page", () => ({
  SecurityRequestHistoryPage: (props: SecurityRequestHistoryPageProps) => {
    mocks.historyProps = props;
    return (
      <button type="button" onClick={props.onBack}>
        返回历史入口
      </button>
    );
  },
}));
vi.mock("./external-proxy-request-types-page", () => ({
  ExternalProxyRequestTypesPage: (props: ExternalProxyRequestTypesPageProps) => {
    mocks.proxyTypesProps = props;
    return (
      <button type="button" onClick={props.onBack}>
        返回代理入口
      </button>
    );
  },
}));
vi.mock("./security-request-types-page", () => ({
  SecurityRequestTypesPage: (props: SecurityRequestTypesPageProps) => {
    mocks.toolTypesProps = props;
    return (
      <button type="button" onClick={props.onBack}>
        返回工具入口
      </button>
    );
  },
}));

const httpRule: ProjectHttpPermissionRuleDraft = {
  rowId: "edited-http",
  id: "edited-http",
  action: "allow",
  protocols: ["https"],
  hosts: [{ type: "exact", value: "api.example.com" }],
  ports: [443],
  methods: ["GET"],
  path: { type: "prefix", value: "/edited/" },
  enabled: true,
};
const toolRule: ProjectToolAuditRuleDraft = {
  rowId: "edited-tool",
  id: "edited-tool",
  action: "deny",
  providersText: "",
  tool: { type: "exact", value: "Bash" },
  enabled: true,
};

function openLink(sectionTitle: string, action: "查看请求历史" | "查看请求类型") {
  fireEvent.click(
    within(screen.getByRole("region", { name: sectionTitle })).getByRole("button", {
      name: action,
    }),
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  mocks.patch.mockClear();
  mocks.historySupported = true;
  mocks.historyProps = null;
  mocks.proxyTypesProps = null;
  mocks.toolTypesProps = null;
  mocks.config = createMutableDaemonConfig({ externalProxy: { enabled: false, rules: [] } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Host security request page wiring", () => {
  it("opens proxy history with enforcement off and preserves the existing tool route", async () => {
    render(<HostSecurityPage serverId="host" />);
    openLink("外部代理请求记录", "查看请求历史");
    expect(mocks.historyProps).toMatchObject({
      serverId: "host",
      scope: "global",
      kind: "external_proxy",
    });
    fireEvent.click(screen.getByText("返回历史入口"));
    openLink("工具调用请求记录", "查看请求历史");
    expect(mocks.historyProps).toMatchObject({ serverId: "host", scope: "global" });
    expect(mocks.historyProps?.kind).toBeUndefined();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("appends edited HTTP rules only to the draft, rejects duplicates, and preserves tool edits", async () => {
    render(<HostSecurityPage serverId="host" />);
    openLink("工具调用请求记录", "查看请求类型");
    act(() => mocks.toolTypesProps?.onAddRule(toolRule));
    fireEvent.click(screen.getByText("返回工具入口"));
    openLink("外部代理请求记录", "查看请求类型");
    expect(mocks.proxyTypesProps).toMatchObject({ serverId: "host", scope: "global" });
    act(() => mocks.proxyTypesProps?.onAddRule(httpRule));
    expect(() => mocks.proxyTypesProps?.onAddRule({ ...httpRule, id: "duplicate" })).toThrow(
      "该请求类型已在白名单中",
    );
    expect(mocks.patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("返回代理入口"));
    expect(screen.getByDisplayValue("/edited/")).toBeTruthy();
    fireEvent.click(screen.getByText("保存安全策略"));
    await waitFor(() =>
      expect(mocks.patch).toHaveBeenCalledWith(
        expect.objectContaining({
          externalProxy: {
            enabled: false,
            rules: [expect.objectContaining({ id: httpRule.id, path: httpRule.path })],
          },
          toolAudit: expect.objectContaining({
            rules: [expect.objectContaining({ id: toolRule.id, action: "deny" })],
          }),
        }),
      ),
    );
  });

  it("hides proxy links without the history capability and keeps tool links unchanged", () => {
    mocks.historySupported = false;
    render(<HostSecurityPage serverId="host" />);
    expect(screen.queryByText("外部代理请求历史")).toBeNull();
    expect(screen.getByText("工具调用请求历史")).toBeTruthy();
  });
});

describe("Project security request links", () => {
  function editorProps(): ProjectCallPermissionsEditorProps {
    return {
      value: projectCallPermissionsToDraft(undefined),
      onChange: vi.fn(),
      httpRulesEditable: false,
      httpRulesDisabledReason: null,
      httpHistoryVisible: true,
      onOpenProxyHistory: vi.fn(),
      onOpenProxyTypes: vi.fn(),
      onOpenToolHistory: vi.fn(),
      onOpenToolTypes: vi.fn(),
    };
  }

  it("opens independent proxy and tool pages while Project enforcement is unavailable", () => {
    const props = editorProps();
    render(<ProjectCallPermissionsEditor {...props} />);
    openLink("外部代理请求记录", "查看请求历史");
    openLink("外部代理请求记录", "查看请求类型");
    openLink("工具调用请求记录", "查看请求历史");
    openLink("工具调用请求记录", "查看请求类型");
    expect(props.onOpenProxyHistory).toHaveBeenCalledOnce();
    expect(props.onOpenProxyTypes).toHaveBeenCalledOnce();
    expect(props.onOpenToolHistory).toHaveBeenCalledOnce();
    expect(props.onOpenToolTypes).toHaveBeenCalledOnce();
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it("respects the history capability separately from HTTP rule editability", () => {
    const props = editorProps();
    render(<ProjectCallPermissionsEditor {...props} httpHistoryVisible={false} />);
    expect(screen.queryByText("外部代理请求历史")).toBeNull();
    expect(screen.getByText("工具调用请求历史")).toBeTruthy();
  });

  it("maps proxy page variants to the existing parent notification contract", () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../../project-settings-screen.tsx"),
      "utf8",
    );
    expect(source).toContain(
      'setSecurityRequestPage("proxy-history");\n    onSecurityRequestPageChange("history");',
    );
    expect(source).toContain(
      'setSecurityRequestPage("proxy-types");\n    onSecurityRequestPageChange("types");',
    );
    expect(source).toContain("httpHistoryVisible={securityHistoryFeature}");
    expect(source).toContain("onAddRule={handleAddEditedHttpRule}");
    expect(source).not.toContain("SecurityRequestHistorySection");
  });
});
