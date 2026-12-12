// @vitest-environment jsdom
import { createElement, useEffect, type ReactNode, type ChangeEvent } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { NotificationsPanel, startNotificationPresence } from "../../client/notifications.js";
import { RecoveryPanel } from "../../client/recovery.js";
import { notificationSnapshotSchema } from "../../shared/notifications.js";
import { recoverySnapshotSchema } from "../../shared/recovery.js";

const transport = vi.hoisted(() => ({
  calls: vi.fn(),
  observerRemoved: vi.fn(),
  streamRemoved: vi.fn(),
  methods: new Map<string, (input: unknown) => Promise<unknown>>(),
}));
interface MockNativeProps {
  children?: ReactNode;
  accessibilityRole?: string;
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  value?: string;
  onChangeText?: (value: string) => void;
}
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => transport.methods.get(contract.name),
  useSubscription: () => {
    useEffect(
      () => () => {
        transport.streamRemoved();
      },
      [],
    );
    return { status: "live" };
  },
}));
vi.mock("react-native", () => ({
  StyleSheet: {
    create: (value: unknown) => value,
    flatten: (value: unknown) => value,
  },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: transport.observerRemoved }),
  },
  View: ({ children }: MockNativeProps) => createElement("div", {}, children),
  ScrollView: ({ children }: MockNativeProps) => createElement("div", {}, children),
  Text: ({ children, accessibilityRole }: MockNativeProps) =>
    createElement("span", { role: accessibilityRole }, children),
  Pressable: ({ children, onPress, disabled, accessibilityLabel }: MockNativeProps) =>
    createElement(
      "button",
      { onClick: onPress, disabled, "aria-label": accessibilityLabel },
      children,
    ),
  TextInput: ({ value, onChangeText, accessibilityLabel }: MockNativeProps) =>
    createElement("textarea", {
      value,
      "aria-label": accessibilityLabel,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => onChangeText?.(event.target.value),
    }),
}));
const props: PluginScreenProps = {
  host: { id: "test-host", label: "隔离主机" },
  theme: {
    colors: {
      surface0: "#fff",
      surface1: "#eee",
      surface2: "#ddd",
      border: "#888",
      foreground: "#000",
      foregroundMuted: "#333",
      accent: "#008",
      accentForeground: "#fff",
      statusSuccess: "#080",
      statusWarning: "#880",
      statusDanger: "#800",
    },
  },
  layout: { compact: true, platform: "web" },
  params: {},
  openScreen: vi.fn(),
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  transport.methods.clear();
  vi.clearAllMocks();
});
function mount(Component: typeof NotificationsPanel) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(createElement(QueryClientProvider, { client }, createElement(Component, props)));
}
function method(name: string, result: unknown) {
  transport.methods.set(name, async (input) => {
    transport.calls(name, input);
    return result;
  });
}
test("notifications panel saves native config, reports actual failure and releases presence/streams", async () => {
  const snapshot = notificationSnapshotSchema.parse({
    config: {},
    deliveries: [],
    pending: 0,
    commandFingerprint: "fp",
    commandConfirmationPath: "/isolated/confirm",
    limitations: ["测试能力边界"],
  });
  method("notifications.get", snapshot);
  method("notifications.save", snapshot);
  method("notifications.manual", { status: "not_delivered" });
  method("notifications.presence", { accepted: true });
  method("notifications.test", {
    ok: false,
    error: "原生通知不可用",
    attempts: 1,
  });
  const view = mount(NotificationsPanel);
  await waitFor(() =>
    expect((screen.getByLabelText("通知配置 JSON") as HTMLTextAreaElement).value).toContain(
      "failed_only",
    ),
  );
  fireEvent.change(screen.getByLabelText("通知配置 JSON"), {
    target: { value: '{"enabled":false}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() =>
    expect(transport.calls).toHaveBeenCalledWith("notifications.save", {
      enabled: false,
    }),
  );
  await screen.findByText("配置已持久化");
  fireEvent.change(screen.getByLabelText("提醒正文"), {
    target: { value: "本地测试" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送提醒" }));
  await screen.findByText("没有通道确认接收，请检查诊断");
  view.unmount();
  expect(transport.observerRemoved).toHaveBeenCalledTimes(1);
  expect(transport.streamRemoved).toHaveBeenCalledTimes(1);
  expect(transport.calls).toHaveBeenCalledWith(
    "notifications.presence",
    expect.objectContaining({ focused: false }),
  );
});

test("recovery panel confirms through typed RPC and never labels accepted continuation as complete", async () => {
  const record = {
    id: "r",
    key: "a:t",
    agentId: "a",
    workspaceId: "w",
    turnId: "t",
    root: "a:t",
    prompt: "完成测试",
    interruptedAt: Date.now(),
    detectedAt: Date.now(),
    attempt: 0,
    status: "pending_confirm",
    reason: null,
    decision: null,
    decidedAt: null,
    recoveryTurnId: null,
  };
  const snapshot = recoverySnapshotSchema.parse({
    config: { mode: "confirm" },
    records: [record],
    auditError: null,
    limitations: ["测试能力边界"],
  });
  const accepted = recoverySnapshotSchema.parse({
    ...snapshot,
    records: [{ ...record, status: "resumed", decision: "human" }],
  });
  method("recovery.get", snapshot);
  method("recovery.save", snapshot);
  method("recovery.audit", snapshot);
  method("recovery.decide", accepted);
  mount(RecoveryPanel);
  await screen.findByRole("button", { name: "确认续跑" });
  fireEvent.click(screen.getByRole("button", { name: "确认续跑" }));
  await screen.findByText("续跑请求已接收，执行结果请查看会话");
  expect(transport.calls).toHaveBeenCalledWith("recovery.decide", {
    id: "r",
    action: "resume",
  });
});

test("registration presence remains focused after the notification panel unmounts", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const snapshot = notificationSnapshotSchema.parse({
    config: {},
    deliveries: [],
    pending: 0,
    commandFingerprint: "fp",
    commandConfirmationPath: "/isolated/confirm",
    limitations: [],
  });
  method("notifications.get", snapshot);
  method("notifications.presence", { accepted: true });
  const stop = startNotificationPresence(transport.methods.get("notifications.presence")!, {
    clientId: "registration",
  });
  try {
    const view = mount(NotificationsPanel);
    await screen.findByRole("button", { name: "关闭通知" });
    view.unmount();
    window.dispatchEvent(new Event("focus"));
    await waitFor(() =>
      expect(transport.calls).toHaveBeenLastCalledWith("notifications.presence", {
        clientId: "registration",
        focused: true,
      }),
    );
    stop();
    await waitFor(() =>
      expect(transport.calls).toHaveBeenLastCalledWith("notifications.presence", {
        clientId: "registration",
        focused: false,
      }),
    );
  } finally {
    stop();
    focus.mockRestore();
  }
});
