/** @vitest-environment jsdom */
import React, { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { HostChannelsPage } from "./host-resource-pages";
import type { LarkChannelDetailNavigation } from "./channels/lark-channel-section";

// unistyles constructs its web runtime at import time; @vitest-environment jsdom
// skips vitest.config.ts setupFiles, so hoist the matchMedia shim before imports.
vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      addEventListener: () => {},
      addListener: () => {},
      dispatchEvent: () => false,
      matches: false,
      media: "",
      onchange: null,
      removeEventListener: () => {},
      removeListener: () => {},
    }),
  });
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (Component: React.ComponentType) => Component,
}));

vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host" }, { serverId: "other-host" }],
}));
vi.mock("@/agent-skills", () => ({ AgentSkillsSection: () => null }));
vi.mock("./assistants/assistants-section", () => ({
  AssistantEditorPage: () => null,
  AssistantsSection: () => null,
}));
vi.mock("./assistants/assistant-memory-editor-page", () => ({
  AssistantMemoryEditorPage: () => null,
}));
vi.mock("./agents/instruction-templates-section", () => ({
  InstructionTemplateEditorPage: () => null,
  InstructionTemplatesListPage: () => null,
}));
vi.mock("./mcp/mcp-section", () => ({ McpEditorPage: () => null, McpSection: () => null }));
vi.mock("./memory/memory-section", () => ({ MemorySection: () => null }));
vi.mock("./memory/memory-settings-page", () => ({ MemorySettingsPage: () => null }));
vi.mock("./plugins/plugins-section", () => ({ PluginsSection: () => null }));
vi.mock("./skills/skills-section", () => ({
  SkillEditorPage: () => null,
  SkillsSection: () => null,
}));
vi.mock("./teams/teams-section", () => ({
  TeamEditorPage: () => null,
  TeamsSection: () => null,
}));
vi.mock("./channels/wecom-channel-section", () => ({
  WecomChannelSection: ({
    onDetailNavigationChange,
  }: {
    onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
  }) => {
    const [editing, setEditing] = useState(false);
    useEffect(() => {
      onDetailNavigationChange?.(
        editing ? { title: "编辑企业微信机器人", onBack: () => setEditing(false) } : null,
      );
    }, [editing, onDetailNavigationChange]);
    return (
      <section aria-label="企业微信配置">
        {editing ? (
          <button type="button" onClick={() => setEditing(false)}>
            保存企业微信配置
          </button>
        ) : (
          <button type="button" onClick={() => setEditing(true)}>
            编辑企业微信机器人
          </button>
        )}
      </section>
    );
  },
}));
vi.mock("./channels/lark-channel-section", () => ({
  LarkChannelSection: ({
    onDetailNavigationChange,
  }: {
    onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
  }) => {
    const [editing, setEditing] = useState(false);
    useEffect(() => {
      onDetailNavigationChange?.(
        editing ? { title: "编辑群消息处理器", onBack: () => setEditing(false) } : null,
      );
    }, [editing, onDetailNavigationChange]);
    return editing ? (
      <section aria-label="群消息处理器编辑">
        <button type="button" onClick={() => setEditing(false)}>
          保存修改
        </button>
      </section>
    ) : (
      <button type="button" onClick={() => setEditing(true)}>
        编辑群消息处理器
      </button>
    );
  },
}));

afterEach(cleanup);

test("shows Wecom save only in the channel overview, including without a navigation listener", () => {
  render(<HostChannelsPage serverId="host" />);
  expect(screen.getByRole("button", { name: "编辑企业微信机器人" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "编辑群消息处理器" }));
  expect(screen.queryByRole("region", { name: "企业微信配置" })).toBeNull();
  expect(screen.getByRole("button", { name: "保存修改" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  expect(screen.getByRole("button", { name: "编辑企业微信机器人" })).toBeTruthy();
});

test("preserves detail navigation and back behavior while hiding unrelated channel forms", () => {
  const onDetailNavigationChange = vi.fn();
  render(<HostChannelsPage serverId="host" onDetailNavigationChange={onDetailNavigationChange} />);
  fireEvent.click(screen.getByRole("button", { name: "编辑群消息处理器" }));
  expect(onDetailNavigationChange).toHaveBeenLastCalledWith({
    title: "编辑群消息处理器",
    onBack: expect.any(Function),
  });
  expect(screen.queryByRole("region", { name: "企业微信配置" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  expect(onDetailNavigationChange).toHaveBeenLastCalledWith(null);
});

test("opens Wecom editing alone and resets detail state when switching hosts", () => {
  const onDetailNavigationChange = vi.fn();
  const view = render(
    <HostChannelsPage serverId="host" onDetailNavigationChange={onDetailNavigationChange} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑企业微信机器人" }));
  expect(screen.queryByRole("button", { name: "编辑群消息处理器" })).toBeNull();
  expect(screen.getByRole("button", { name: "保存企业微信配置" })).toBeTruthy();
  const navigation = onDetailNavigationChange.mock.lastCall?.[0] as LarkChannelDetailNavigation;
  act(() => navigation.onBack());
  expect(screen.getByRole("button", { name: "编辑群消息处理器" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "编辑群消息处理器" }));
  view.rerender(
    <HostChannelsPage serverId="other-host" onDetailNavigationChange={onDetailNavigationChange} />,
  );
  expect(screen.getByRole("button", { name: "编辑企业微信机器人" })).toBeTruthy();
  expect(onDetailNavigationChange).toHaveBeenLastCalledWith(null);
});
