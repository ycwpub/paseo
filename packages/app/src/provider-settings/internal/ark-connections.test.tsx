// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { ArkProviderSheet } from "./ark-provider-sheet";
import { ArkModelSheet } from "./ark-model-sheet";
import { ArkConnections } from "./ark-connections";
import { arkConnectionTranslations } from "@/i18n/resources/ark-connections";
import { modelManagementEnglish, modelManagementChinese } from "@/i18n/resources/model-management";

const state = vi.hoisted(() => ({
  manage: vi.fn(),
  refresh: vi.fn(),
  invalidate: vi.fn(),
  confirm: vi.fn(),
  success: vi.fn(),
  config: { arkConnections: {} as Record<string, ArkConnection> },
  language: "en" as "en" | "zh-CN",
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ manageArkConnection: state.manage }),
  useHostRuntimeIsConnected: () => true,
  useHosts: () => [{ serverId: "remote", label: "Linux development" }],
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate, setQueryData: vi.fn() }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("./management-styles", () => ({ managementStyles: {} }));
vi.mock("lucide-react-native", () => ({ Pencil: () => null, Trash2: () => null }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: state.refresh }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: state.config, isLoading: false }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: state.confirm }));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ show: state.success, error: vi.fn() }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, args?: Record<string, unknown>) => {
      const path = key.split(".");
      let value: unknown = {
        arkConnections: arkConnectionTranslations[state.language],
        ...(state.language === "en" ? modelManagementEnglish : modelManagementChinese),
      };
      for (const part of path) value = (value as Record<string, unknown>)?.[part];
      return typeof value === "string"
        ? value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(args?.[name] ?? ""))
        : key;
    },
  }),
}));
vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));
vi.mock("react-native-unistyles", () => ({ StyleSheet: { create: () => ({}) } }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    onClose,
  }: {
    visible: boolean;
    children?: React.ReactNode;
    onClose: () => void;
  }) =>
    visible ? (
      <div>
        {children}
        <button type="button" onClick={onClose}>
          Close sheet
        </button>
      </div>
    ) : null,
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) => (
    <section>
      {title}
      {children}
    </section>
  ),
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({
    children,
    label,
    hint,
  }: {
    children?: React.ReactNode;
    label: string;
    hint?: string;
  }) => (
    <div>
      {label}
      {hint}
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    children,
    label,
    hint,
    error,
  }: {
    children?: React.ReactNode;
    label: string;
    hint?: string;
    error?: string;
  }) => (
    <label>
      {label}
      {children}
      {hint}
      {error}
    </label>
  ),
  FormTextInput: ({
    value,
    onChangeText,
    testID,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    testID: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.target.value),
      [onChangeText],
    );
    return <input data-testid={testID} value={value} onChange={handleChange} />;
  },
}));
vi.mock("@/components/ui/checkbox", () => ({
  CheckboxRow: ({
    children,
    checked,
    onToggle,
    testID,
  }: {
    children?: React.ReactNode;
    checked: boolean;
    onToggle: () => void;
    testID: string;
  }) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      data-testid={testID}
      onClick={onToggle}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    value,
    onChange,
    options,
    testID,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: { value: string; label: string; id: string }[];
    testID: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => onChange(event.target.value),
      [onChange],
    );
    return (
      <select data-testid={testID} value={value} onChange={handleChange}>
        {options.map((option) => (
          <option key={option.id} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  },
}));

const connection: ArkConnection = {
  id: "ark-existing",
  endpoint: "ep-example",
  api_key: "ARK_API_KEY",
  base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
};
const emptyModelConnection: ArkConnection = {
  id: "ark-existing",
  endpoint: "",
  api_key: "ARK_API_KEY",
  base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
  models: {},
};
const result: ArkConnectionResult = {
  connections: { [connection.id]: connection },
  providerIds: [],
  saved: false,
  diagnostic: {
    credential: { envVar: "ARK_API_KEY", status: "available" },
    agents: [
      { agent: "codex", status: "available" },
      { agent: "claude", status: "unsupported" },
      { agent: "traecli", status: "missing" },
      { agent: "opencode", status: "error" },
    ],
    verified: true,
    model: { model: "Model returned", contextWindow: 128000, source: "local" },
    warnings: [
      "Agent CLI runtime and native tool execution must be verified separately.",
      "Using a conservative 128,000 token local budget; upstream context capacity is unverified.",
      "English host warning",
    ],
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  state.language = "en";
  state.config = { arkConnections: {} };
  state.manage.mockResolvedValue(result);
  state.refresh.mockResolvedValue(undefined);
  state.invalidate.mockResolvedValue(undefined);
  state.confirm.mockResolvedValue(true);
});
afterEach(cleanup);
const noop = () => {};
function openProviderSheet() {
  render(<ArkProviderSheet serverId="remote" visible onClose={noop} onSaved={noop} />);
  fireEvent.change(screen.getByTestId("ark-api_key"), { target: { value: "ARK_API_KEY" } });
}
function openModelSheet() {
  render(
    <ArkModelSheet
      serverId="remote"
      visible
      connection={emptyModelConnection}
      onClose={noop}
      onSaved={noop}
    />,
  );
  fireEvent.change(screen.getByTestId("ark-endpoint"), { target: { value: "ep-example" } });
}

it("shows host and provider fields with defaults; saves a new provider", async () => {
  openProviderSheet();
  expect(screen.getByText(/Linux development/)).toBeTruthy();
  expect((screen.getByTestId("ark-base_url") as HTMLInputElement).value).toBe(connection.base_url);
  fireEvent.change(screen.getByTestId("ark-providerName"), { target: { value: "Team provider" } });
  fireEvent.change(screen.getByTestId("ark-wire_api"), { target: { value: "chat_completions" } });
  fireEvent.click(screen.getByTestId("ark-terminal"));
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          providerName: "Team provider",
          wire_api: "chat_completions",
          addTerminal: true,
          api_key: "ARK_API_KEY",
        }),
      }),
    ),
  );
});

it("shows model fields and all agent choices; saves their combined selection", async () => {
  openModelSheet();
  fireEvent.click(screen.getByTestId("ark-agent-claude"));
  fireEvent.click(screen.getByTestId("ark-agent-traecli"));
  fireEvent.click(screen.getByTestId("ark-agent-opencode"));
  fireEvent.change(screen.getByTestId("ark-name"), { target: { value: "Team model" } });
  fireEvent.change(screen.getByTestId("ark-contextWindow"), { target: { value: "64000" } });
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          id: "ark-existing",
          name: "Team model",
          contextWindow: 64000,
          agents: ["codex", "claude", "traecli", "opencode"],
        }),
      }),
    ),
  );
});

it("localizes warnings and CLI statuses without claiming native runtime validation", async () => {
  state.language = "zh-CN";
  openProviderSheet();
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() =>
    expect(screen.getByTestId("ark-diagnostic").textContent).toContain("模型测试通过"),
  );
  const text = screen.getByTestId("ark-diagnostic").textContent;
  expect(text).toContain("运行时尚未验证");
  expect(text).toContain("不支持");
  expect(text).toContain("未安装");
  expect(text).toContain("本地预算");
  expect(text).not.toContain("English host warning");
  expect(text).not.toContain("must be verified separately");
});

it("check reports model not tested when verified is false", async () => {
  state.manage.mockResolvedValue({
    ...result,
    diagnostic: { ...result.diagnostic, verified: false },
  });
  openProviderSheet();
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() =>
    expect(screen.getByTestId("ark-diagnostic").textContent).toContain("Model not tested"),
  );
  expect(screen.queryByText("Model test passed")).toBeNull();
});

it("lists managed connections and opens the provider editor with the stable id", async () => {
  state.config = { arkConnections: { [connection.id]: connection } };
  render(<ArkConnections serverId="remote" />);
  fireEvent.click(screen.getByTestId("ark-details-ark-existing"));
  fireEvent.click(screen.getByTestId("ark-edit-ark-existing"));
  expect((screen.getByTestId("ark-base_url") as HTMLInputElement).value).toBe(connection.base_url);
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() => expect(state.manage.mock.calls[0][0].connection.id).toBe("ark-existing"));
});

it("opens the model editor from the provider detail and saves a new model", async () => {
  state.config = { arkConnections: { [connection.id]: connection } };
  render(<ArkConnections serverId="remote" />);
  fireEvent.click(screen.getByTestId("ark-details-ark-existing"));
  fireEvent.click(screen.getByTestId("ark-add-model-ark-existing"));
  expect(screen.getByTestId("ark-endpoint")).toBeTruthy();
  fireEvent.change(screen.getByTestId("ark-endpoint"), { target: { value: "ep-new" } });
  fireEvent.click(screen.getByTestId("ark-save"));
  await waitFor(() =>
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          id: "ark-existing",
          models: expect.objectContaining({
            "ep-new": expect.objectContaining({ endpoint: "ep-new" }),
          }),
        }),
      }),
    ),
  );
});

it("confirms removal and refreshes both config and providers without generic provider patches", async () => {
  state.config = { arkConnections: { [connection.id]: connection } };
  state.manage.mockResolvedValue({
    ...result,
    connections: {},
    saved: true,
    diagnostic: undefined,
  });
  render(<ArkConnections serverId="remote" />);
  fireEvent.click(screen.getByTestId("ark-details-ark-existing"));
  fireEvent.click(screen.getByTestId("delete-provider-ark-existing"));
  expect(screen.getByTestId("management-delete-agent").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByTestId("management-delete-confirm"));
  await waitFor(() => expect(state.refresh).toHaveBeenCalledOnce());
  expect(state.confirm).not.toHaveBeenCalled();
  expect(state.manage).toHaveBeenCalledWith({
    action: "remove",
    connectionId: "ark-existing",
    scope: "paseo",
  });
  expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["daemon-config", "remote"] });
});

it("does not remove when confirmation is cancelled", async () => {
  state.config = { arkConnections: { [connection.id]: connection } };
  state.confirm.mockResolvedValue(false);
  render(<ArkConnections serverId="remote" />);
  fireEvent.click(screen.getByTestId("ark-details-ark-existing"));
  fireEvent.click(screen.getByTestId("delete-provider-ark-existing"));
  fireEvent.click(screen.getByTestId("management-delete-cancel"));
  await act(async () => {});
  expect(state.manage).not.toHaveBeenCalled();
  expect(state.refresh).not.toHaveBeenCalled();
});

it.each([
  ["missing", "未设置"],
  ["empty", "为空"],
  ["error", "读取失败"],
] as const)("localizes the %s credential status", async (status, label) => {
  state.language = "zh-CN";
  state.manage.mockResolvedValue({
    ...result,
    diagnostic: {
      ...result.diagnostic,
      verified: false,
      credential: { envVar: "ARK_API_KEY", status, message: "Raw English credential error" },
    },
  });
  openProviderSheet();
  fireEvent.click(screen.getByTestId("ark-check"));
  await waitFor(() => expect(screen.getByTestId("ark-diagnostic").textContent).toContain(label));
  expect(screen.getByTestId("ark-diagnostic").textContent).not.toContain(
    "Raw English credential error",
  );
});

it("preserves a managed connection and shows localized failure when removal fails", async () => {
  state.language = "zh-CN";
  state.config = { arkConnections: { [connection.id]: connection } };
  state.manage.mockRejectedValueOnce(new Error("Unsupported ark_connection_request"));
  render(<ArkConnections serverId="remote" />);
  fireEvent.click(screen.getByTestId("ark-details-ark-existing"));
  fireEvent.click(screen.getByTestId("delete-provider-ark-existing"));
  fireEvent.click(screen.getByTestId("management-delete-confirm"));
  await waitFor(() => expect(screen.getByText(/更新主机/)).toBeTruthy());
  expect(screen.getByTestId("ark-edit-ark-existing")).toBeTruthy();
  expect(state.refresh).not.toHaveBeenCalled();
});

it("ignores late removal UI effects after unmount while refreshing a persisted removal", async () => {
  state.config = { arkConnections: { [connection.id]: connection } };
  let resolve!: (result: ArkConnectionResult) => void;
  state.manage.mockReturnValueOnce(
    new Promise<ArkConnectionResult>((done) => {
      resolve = done;
    }),
  );
  const view = render(<ArkConnections serverId="remote" />);
  fireEvent.click(screen.getByTestId("ark-details-ark-existing"));
  fireEvent.click(screen.getByTestId("delete-provider-ark-existing"));
  fireEvent.click(screen.getByTestId("management-delete-confirm"));
  await waitFor(() => expect(state.manage).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => {
    resolve({ ...result, saved: true, connections: {} });
  });
  expect(state.refresh).toHaveBeenCalledOnce();
  expect(state.success).not.toHaveBeenCalled();
});
