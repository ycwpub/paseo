/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { UseWecomChannelResult } from "./use-wecom-channel";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";
import { WecomChannelSection } from "./wecom-channel-section";
import { zhCN } from "@/i18n/resources/zh-CN";

const state = vi.hoisted(() => ({
  channel: {} as UseWecomChannelResult,
  supported: true,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_id: string, feature: string) => feature === "wecomChannel" && state.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeSnapshot: () => null,
}));
vi.mock("./use-wecom-onboarding", () => ({
  useWecomLiveStatus: () => ({ status: null, error: null }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("./use-wecom-channel", () => ({ useWecomChannel: () => state.channel }));
// This suite verifies legacy hosts; managed hosts are covered in Chromium separately.
vi.mock("./wecom-management-section", () => ({ WecomManagementSection: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const value = key
        .split(".")
        .reduce<unknown>((current, part) => (current as Record<string, unknown>)?.[part], zhCN);
      return typeof value === "string" ? value : key;
    },
  }),
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({
    title,
    children,
    trailing,
  }: {
    title: string;
    children: ReactNode;
    trailing?: ReactNode;
  }) => (
    <section aria-label={title}>
      {trailing}
      {children}
    </section>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
    <label>
      {label}
      {children}
      {hint && <small>{hint}</small>}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    onChangeText,
    secureTextEntry,
  }: {
    initialValue: string;
    onChangeText: (text: string) => void;
    secureTextEntry?: boolean;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.target.value),
      [onChangeText],
    );
    return (
      <input
        defaultValue={initialValue}
        type={secureTextEntry ? "password" : "text"}
        onChange={handleChange}
      />
    );
  },
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onValueChange(event.target.checked),
      [onValueChange],
    );
    return (
      <input
        type="checkbox"
        checked={value}
        disabled={disabled}
        aria-label={accessibilityLabel}
        onChange={handleChange}
      />
    );
  },
}));

beforeEach(() => {
  state.supported = true;
  state.channel = {
    config: { botId: "", enabled: false, hasSecret: false },
    isLoading: false,
    isConnected: true,
    isMutating: false,
    error: null,
    mutationError: null,
    configure: vi.fn(async () => ({ botId: "new-bot", enabled: true, hasSecret: true })),
    setEnabled: vi.fn(async () => ({ botId: "existing-bot", enabled: true, hasSecret: true })),
  };
});
afterEach(cleanup);

test("keeps credentials and save out of the overview and opens an add page", () => {
  const navigation = vi.fn();
  render(<WecomChannelSection serverId="host" onDetailNavigationChange={navigation} />);
  expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  expect(screen.queryByLabelText("Bot ID")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "添加企业微信机器人" }));
  expect(screen.getByLabelText("Bot ID")).toBeTruthy();
  expect(navigation).toHaveBeenLastCalledWith({
    title: "添加企业微信机器人",
    onBack: expect.any(Function),
  });
});

test("validates required credentials, saves edited values and returns only after success", async () => {
  let resolve!: (config: NonNullable<UseWecomChannelResult["config"]>) => void;
  state.channel.configure = vi.fn(
    () =>
      new Promise<NonNullable<UseWecomChannelResult["config"]>>((done) => {
        resolve = done;
      }),
  );
  const navigation = vi.fn();
  render(<WecomChannelSection serverId="host" onDetailNavigationChange={navigation} />);
  fireEvent.click(screen.getByRole("button", { name: "添加企业微信机器人" }));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(state.channel.configure).not.toHaveBeenCalled();
  expect(screen.getByText("请输入企业微信机器人 Bot ID")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Bot ID"), { target: { value: " new-bot " } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(screen.getByText("请输入企业微信机器人 Secret")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Secret"), { target: { value: " new-secret " } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(state.channel.configure).toHaveBeenCalledWith({
    botId: "new-bot",
    secret: "new-secret",
    enabled: true,
  });
  expect(screen.getByRole("button", { name: "保存" }).hasAttribute("disabled")).toBe(true);
  await act(async () => resolve({ botId: "new-bot", enabled: true, hasSecret: true }));
  expect(screen.queryByLabelText("Bot ID")).toBeNull();
  expect(navigation).toHaveBeenLastCalledWith(null);
});

test("edits a configured bot and preserves its secret when left blank", async () => {
  state.channel.config = { botId: "existing-bot", enabled: false, hasSecret: true };
  render(<WecomChannelSection serverId="host" />);
  expect(screen.queryByRole("button", { name: "添加企业微信机器人" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  expect((screen.getByLabelText("Bot ID") as HTMLInputElement).value).toBe("existing-bot");
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  await waitFor(() =>
    expect(state.channel.configure).toHaveBeenCalledWith({
      botId: "existing-bot",
      secret: undefined,
      enabled: false,
    }),
  );
  expect(screen.queryByLabelText("Bot ID")).toBeNull();
});

test("retains the form and reports save failures without unhandled rejection", async () => {
  state.channel.config = { botId: "existing-bot", enabled: false, hasSecret: true };
  state.channel.configure = vi.fn(async () => {
    throw new Error("连接失败");
  });
  render(<WecomChannelSection serverId="host" />);
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("Bot ID"), { target: { value: "updated-bot" } });
  fireEvent.change(screen.getByLabelText("Secret"), { target: { value: "updated-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  await waitFor(() => expect(screen.getByText("连接失败")).toBeTruthy());
  expect((screen.getByLabelText("Bot ID") as HTMLInputElement).value).toBe("updated-bot");
});

test("discards unsaved edits on back and reads current configuration on reopen", () => {
  state.channel.config = { botId: "existing-bot", enabled: false, hasSecret: true };
  const navigation = vi.fn();
  render(<WecomChannelSection serverId="host" onDetailNavigationChange={navigation} />);
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("Bot ID"), { target: { value: "unsaved-bot" } });
  const detail = navigation.mock.lastCall?.[0] as LarkChannelDetailNavigation | undefined;
  if (!detail) throw new Error("Missing Wecom editor navigation");
  act(() => detail.onBack());
  expect(state.channel.configure).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  expect((screen.getByLabelText("Bot ID") as HTMLInputElement).value).toBe("existing-bot");
});

test("does not offer adding bots before configuration is loaded or while disconnected", () => {
  state.channel.isLoading = true;
  const view = render(<WecomChannelSection serverId="host" />);
  expect(screen.getByRole("button", { name: "添加企业微信机器人" }).hasAttribute("disabled")).toBe(
    true,
  );
  state.channel.isLoading = false;
  state.channel.isConnected = false;
  view.rerender(<WecomChannelSection serverId="host" />);
  expect(screen.getByRole("button", { name: "添加企业微信机器人" }).hasAttribute("disabled")).toBe(
    true,
  );
});
