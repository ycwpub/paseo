/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { UseMiniappContactsResult } from "@/data/use-miniapp-contacts";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";
import { HostChannelsPage } from "../host-resource-pages";
import { LarkContactDirectoryEntry } from "./lark-contact-directory-section";

function noop() {}
const additionalEntry = <div>小程序入口</div>;
const standaloneEntry = <button type="button">独立小程序入口</button>;
let ActualLarkChannelSection: (typeof import("./lark-channel-section"))["LarkChannelSection"];
beforeAll(async () => {
  const actual =
    await vi.importActual<typeof import("./lark-channel-section")>("./lark-channel-section");
  ActualLarkChannelSection = actual.LarkChannelSection;
}, 30_000);

const state = vi.hoisted(() => ({
  contacts: {} as UseMiniappContactsResult,
  larkSupported: true,
  larkLoading: false,
  larkError: null as Error | null,
}));
vi.mock("@/data/use-miniapp-contacts", () => ({ useMiniappContacts: () => state.contacts }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host" }, { serverId: "other" }],
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => state.larkSupported }));
vi.mock("./use-lark-channel", () => ({
  useLarkChannel: () => ({ isLoading: state.larkLoading, error: state.larkError, status: null }),
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn(async () => {}) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/press-highlight", () => ({ PressHighlight: () => null }));
vi.mock("@/components/ui/form-field", () => ({ Field: () => null, FormTextInput: () => null }));
vi.mock("@/components/ui/select-field", () => ({ SelectField: () => null }));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ providers: [] }),
}));
vi.mock("@/projects/lark/lark-user-oauth-card", () => ({ LarkUserOAuthCard: () => null }));
vi.mock("./lark-reminder-section", () => ({
  LarkReminderEditor: () => null,
  LarkReminderSection: () => null,
}));
vi.mock("./lark-substitute-mode-section", () => ({
  LarkSubstituteModeEditor: () => null,
  LarkSubstituteModeSection: () => null,
}));
vi.mock("./lark-substitute-task-list-page", () => ({ LarkSubstituteTaskListPage: () => null }));
vi.mock("./lark-group-message-processor-section", () => ({
  LarkGroupMessageProcessorSection: () => null,
}));
vi.mock("./lark-group-message-processor-editor", () => ({
  LarkGroupMessageProcessorEditor: () => null,
}));
vi.mock("./lark-group-message-processor-task-list-page", () => ({
  LarkGroupMessageProcessorTaskListPage: () => null,
}));
vi.mock("./lark-answer-evaluation-section", () => ({
  LarkAnswerEvaluationEntry: () => null,
  LarkAnswerEvaluationSection: () => null,
}));
vi.mock("./lark-voice-summary-section", () => ({ LarkVoiceSummarySection: () => null }));
vi.mock("./lark-handoff-section", () => ({ LarkHandoffSection: () => null }));
vi.mock("./lark-lane-section", () => ({ LarkLaneSection: () => null }));
vi.mock("@/plugins/client-state/connected-hosts", () => ({
  connectedPluginHosts: { getSnapshot: () => [], subscribe: () => () => {} },
}));
vi.mock("./miniapp-contacts-section", () => ({
  MiniappContactDirectoryEntry: ({
    contacts,
    onOpen,
  }: {
    contacts: UseMiniappContactsResult;
    onOpen: () => void;
  }) => (
    <div>
      小程序联系人（{contacts.directory?.contacts.length ?? 0}）
      <button type="button" onClick={onOpen}>
        管理小程序
      </button>
    </div>
  ),
  MiniappContactDirectoryPage: () => <div>小程序管理详情</div>,
}));
vi.mock("./lark-channel-section", () => ({
  LarkChannelSection: ({ directoryEntry }: { directoryEntry?: ReactNode }) => (
    <>
      <div>飞书渠道概览</div>
      {state.larkSupported ? (
        <LarkContactDirectoryEntry
          bots={[]}
          directory={null}
          onOpen={noop}
          additionalEntry={directoryEntry}
        />
      ) : (
        <section aria-label="通讯录">{directoryEntry}</section>
      )}
    </>
  ),
}));
vi.mock("./wecom-channel-section", () => ({
  WecomChannelSection: () => <div>企业微信渠道概览</div>,
}));
vi.mock("@/agent-skills", () => ({ AgentSkillsSection: () => null }));
vi.mock("../assistants/assistants-section", () => ({
  AssistantEditorPage: () => null,
  AssistantsSection: () => null,
}));
vi.mock("../assistants/assistant-memory-editor-page", () => ({
  AssistantMemoryEditorPage: () => null,
}));
vi.mock("../agents/instruction-templates-section", () => ({
  InstructionTemplateEditorPage: () => null,
  InstructionTemplatesListPage: () => null,
}));
vi.mock("../mcp/mcp-section", () => ({ McpEditorPage: () => null, McpSection: () => null }));
vi.mock("../memory/memory-section", () => ({ MemorySection: () => null }));
vi.mock("../memory/memory-settings-page", () => ({ MemorySettingsPage: () => null }));
vi.mock("../plugins/plugins-section", () => ({ PluginsSection: () => null }));
vi.mock("../skills/skills-section", () => ({
  SkillEditorPage: () => null,
  SkillsSection: () => null,
}));
vi.mock("../teams/teams-section", () => ({ TeamEditorPage: () => null, TeamsSection: () => null }));

beforeEach(() => {
  state.larkSupported = true;
  state.larkLoading = false;
  state.larkError = null;
  state.contacts = {
    directory: { contacts: [], revision: 0 },
    scopeKey: "host:client",
    supported: true,
    isConnected: true,
    isLoading: false,
    isMutating: false,
    error: null,
    create: vi.fn(async () => true),
    update: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    refetch: vi.fn(async () => {}),
  };
});
afterEach(cleanup);

test("小程序和飞书联系人共享唯一通讯录分组，无机器人时仍可打开小程序详情", () => {
  const navigation = vi.fn();
  render(<HostChannelsPage serverId="host" onDetailNavigationChange={navigation} />);
  expect(screen.getAllByRole("region", { name: "通讯录" })).toHaveLength(1);
  expect(screen.getByText("飞书联系人（0）")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "管理小程序" }));
  expect(screen.getByText("小程序管理详情")).toBeTruthy();
  expect(screen.queryByText("飞书渠道概览")).toBeNull();
  expect(screen.queryByText("企业微信渠道概览")).toBeNull();
  expect(navigation).toHaveBeenLastCalledWith({
    title: "小程序联系人",
    onBack: expect.any(Function),
  });
  const detail = navigation.mock.lastCall?.[0] as LarkChannelDetailNavigation;
  act(() => detail.onBack());
  expect(screen.getByText("企业微信渠道概览")).toBeTruthy();
});

test("不支持飞书时独立入口仍可使用，切换 Host 返回概览并清空导航", () => {
  state.larkSupported = false;
  const navigation = vi.fn();
  const view = render(<HostChannelsPage serverId="host" onDetailNavigationChange={navigation} />);
  fireEvent.click(screen.getByRole("button", { name: "管理小程序" }));
  view.rerender(<HostChannelsPage serverId="other" onDetailNavigationChange={navigation} />);
  expect(screen.queryByText("小程序管理详情")).toBeNull();
  expect(screen.getByRole("button", { name: "管理小程序" })).toBeTruthy();
  expect(navigation).toHaveBeenLastCalledWith(null);
  view.unmount();
  expect(navigation).toHaveBeenLastCalledWith(null);
});

test("插槽在飞书联系人卡片内且不影响原入口", () => {
  render(
    <LarkContactDirectoryEntry
      bots={[]}
      directory={null}
      onOpen={noop}
      additionalEntry={additionalEntry}
    />,
  );
  const group = screen.getByRole("region", { name: "通讯录" });
  expect(group.contains(screen.getByText("小程序入口"))).toBe(true);
  expect(screen.getByRole("button", { name: "管理" }).hasAttribute("disabled")).toBe(true);
});

test("真实飞书外层在不支持、加载或错误状态下仍保留独立通讯录入口", () => {
  state.larkSupported = false;
  const view = render(
    <ActualLarkChannelSection serverId="host" directoryEntry={standaloneEntry} />,
  );
  expect(screen.getAllByRole("region", { name: "通讯录" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "独立小程序入口" })).toBeTruthy();
  state.larkSupported = true;
  state.larkLoading = true;
  view.rerender(<ActualLarkChannelSection serverId="host" directoryEntry={standaloneEntry} />);
  expect(screen.getByRole("button", { name: "独立小程序入口" })).toBeTruthy();
  state.larkLoading = false;
  state.larkError = new Error("飞书读取失败");
  view.rerender(<ActualLarkChannelSection serverId="host" directoryEntry={standaloneEntry} />);
  expect(screen.getByRole("button", { name: "独立小程序入口" })).toBeTruthy();
});
