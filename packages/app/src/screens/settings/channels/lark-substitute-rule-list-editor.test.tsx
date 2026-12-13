/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  LarkDirectoryChat,
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceUserRule,
} from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ConversationRuleRow,
  UserRuleRow,
  LarkSubstituteAudienceRuleListEditor,
  LarkSubstituteMessageRuleListEditor,
} from "./lark-substitute-rule-list-editor";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const { theme } = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, 2: 8, 3: 12 },
    borderRadius: { lg: 8 },
    colors: { foreground: "#fff", surface1: "#111", border: "#444" },
    fontSize: { sm: 12 },
    fontWeight: { medium: "500" },
  },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
}));

vi.mock("@/styles/settings", () => ({
  settingsStyles: { rowError: {}, rowHint: {}, rowTitle: {} },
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
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: ReactNode }) => (
    <label>
      <span>{label}</span>
      {children}
    </label>
  ),
  FormTextInput: ({
    value,
    placeholder,
    onChangeText,
  }: {
    value?: string;
    placeholder?: string;
    onChangeText: (value: string) => void;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        onChangeText(event.currentTarget.value);
      },
      [onChangeText],
    );
    return <input value={value ?? ""} placeholder={placeholder} onChange={handleChange} />;
  },
}));

vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
  }: {
    label: string;
    value?: string | null;
    options: Array<{ value: string; label: string }>;
    onChange: (value: string) => void;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => {
        onChange(event.currentTarget.value);
      },
      [onChange],
    );
    return (
      <label>
        <span>{label}</span>
        <select aria-label={label} value={value ?? ""} onChange={handleChange}>
          <option value="" />
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  },
}));

afterEach(cleanup);

const namedGroupRule: LarkSubstituteAudienceConversationRule = {
  id: "group",
  type: "group",
  chatId: "7663111815336873258",
  groupId: null,
  name: "结算告警群",
};
const unnamedGroupRule: LarkSubstituteAudienceConversationRule = { ...namedGroupRule, name: null };
const emptyGroupRule: LarkSubstituteAudienceConversationRule = { ...unnamedGroupRule, chatId: "" };
const namedUserRule: LarkSubstituteAudienceUserRule = {
  id: "user",
  type: "user_open_id",
  openId: "7123456789",
  name: "张三",
  email: null,
};
const unnamedUserRule: LarkSubstituteAudienceUserRule = { ...namedUserRule, name: null };
const botRule: LarkSubstituteAudienceUserRule = {
  id: "bot",
  type: "bot_app_id",
  appId: "cli_alert",
};

test("shows the saved group name with its ID before the directory loads", () => {
  render(
    <ConversationRuleRow
      rule={namedGroupRule}
      appId="personal_account"
      chats={[]}
      disabled={false}
      groupOnly={false}
      resolveChats={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText("结算告警群（7663111815336873258）")).not.toBeNull();
});

test("keeps a saved user name visible with its ID when contacts are unavailable", () => {
  render(
    <UserRuleRow
      rule={namedUserRule}
      appId="personal_account"
      users={[]}
      disabled={false}
      groupOnly={false}
      resolveUsers={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText("张三（7123456789）")).not.toBeNull();
});

test("shows the bot name together with its App ID", () => {
  render(
    <UserRuleRow
      rule={botRule}
      appId="personal_account"
      users={[]}
      disabled={false}
      groupOnly={false}
      bots={[{ appId: "cli_alert", name: "本地别名", bot: { name: "告警机器人" } }]}
      resolveUsers={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText("告警机器人（cli_alert）")).not.toBeNull();
});

const resolvedGroup: LarkDirectoryChat = {
  appId: "personal_account",
  chatId: "7663111815336873258",
  groupId: "7663111815336873258",
  name: "结算告警群",
  updatedAt: "",
};

test.each([false, true])(
  "keeps a queried group name when selected and reopened (multiple: %s)",
  async (multiple) => {
    const onChange = vi.fn();
    const resolveChats = vi.fn(async () =>
      multiple
        ? [resolvedGroup, { ...resolvedGroup, chatId: "other", name: "其他群" }]
        : [resolvedGroup],
    );
    const props = {
      appId: "personal_account",
      chats: [],
      disabled: false,
      groupOnly: false,
      resolveChats,
      onChange,
    };
    const { rerender } = render(<ConversationRuleRow {...props} rule={emptyGroupRule} />);
    fireEvent.change(screen.getByPlaceholderText("输入群名称或群聊 ID"), {
      target: { value: "结算" },
    });
    fireEvent.click(screen.getByRole("button", { name: "查询群聊" }));
    if (multiple) {
      await screen.findByRole("combobox", { name: "选择匹配的群聊" });
      fireEvent.change(screen.getByRole("combobox", { name: "选择匹配的群聊" }), {
        target: { value: resolvedGroup.chatId },
      });
    }
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith({
        id: "group",
        type: "group",
        chatId: resolvedGroup.chatId,
        groupId: resolvedGroup.groupId,
        name: resolvedGroup.name,
      }),
    );
    rerender(<ConversationRuleRow {...props} rule={onChange.mock.lastCall![0]} />);
    expect(
      screen.getByText("结算告警群（7663111815336873258）", { selector: "div" }),
    ).not.toBeNull();
  },
);

test.each([unnamedGroupRule, { ...unnamedGroupRule, name: "7663111815336873258" }])(
  "loads a missing group name under the selected identity without changing the rule (stored: $name)",
  async (rule) => {
    const resolveChats = vi.fn(async () => [resolvedGroup]);
    const onChange = vi.fn();
    const chats = [{ ...resolvedGroup, name: resolvedGroup.chatId }];
    render(
      <ConversationRuleRow
        rule={rule}
        appId="personal_account"
        chats={chats}
        disabled={false}
        groupOnly={false}
        resolveChats={resolveChats}
        onChange={onChange}
      />,
    );
    expect(await screen.findByText("结算告警群（7663111815336873258）")).not.toBeNull();
    expect(resolveChats).toHaveBeenCalledExactlyOnceWith("personal_account", resolvedGroup.chatId);
    expect(onChange).not.toHaveBeenCalled();
  },
);

test("retains the group ID and shows lookup failures", async () => {
  const resolveChats = vi.fn(async () => {
    throw new Error("群目录读取失败，请重试");
  });
  render(
    <ConversationRuleRow
      rule={unnamedGroupRule}
      appId="personal_account"
      chats={[]}
      disabled={false}
      groupOnly={false}
      resolveChats={resolveChats}
      onChange={vi.fn()}
    />,
  );
  expect(await screen.findByText("群目录读取失败，请重试")).not.toBeNull();
  expect(screen.getByText(resolvedGroup.chatId)).not.toBeNull();
  expect(resolveChats).toHaveBeenCalledTimes(1);
});

test("ignores a group name returned after the identity changes", async () => {
  let finish: (chats: LarkDirectoryChat[]) => void = () => {};
  const resolveChats = vi.fn((appId: string) =>
    appId === "personal_account"
      ? new Promise<LarkDirectoryChat[]>((resolve) => {
          finish = resolve;
        })
      : Promise.resolve([]),
  );
  const props = {
    rule: {
      id: "group",
      type: "group" as const,
      chatId: resolvedGroup.chatId,
      groupId: null,
      name: null,
    },
    chats: [resolvedGroup],
    disabled: false,
    groupOnly: false,
    resolveChats,
    onChange: vi.fn(),
  };
  const { rerender } = render(
    <ConversationRuleRow {...props} chats={[]} appId="personal_account" />,
  );
  await waitFor(() =>
    expect(resolveChats).toHaveBeenCalledWith("personal_account", resolvedGroup.chatId),
  );
  rerender(<ConversationRuleRow {...props} appId="other_account" />);
  await act(async () => finish([resolvedGroup]));
  expect(screen.queryByText("结算告警群（7663111815336873258）")).toBeNull();
  expect(screen.getByText(resolvedGroup.chatId)).not.toBeNull();
});

test("loads a saved user's missing name without accepting contacts from another identity", async () => {
  const resolveUsers = vi.fn(async () => [
    {
      appId: "personal_account",
      openId: "7123456789",
      displayName: "张三",
      email: null,
      updatedAt: "",
    },
    {
      appId: "other_account",
      openId: "7123456789",
      displayName: "其他账号用户",
      email: null,
      updatedAt: "",
    },
  ]);
  render(
    <UserRuleRow
      rule={unnamedUserRule}
      appId="personal_account"
      users={[]}
      disabled={false}
      groupOnly={false}
      resolveUsers={resolveUsers}
      onChange={vi.fn()}
    />,
  );
  expect(await screen.findByText("张三（7123456789）", { selector: "div" })).not.toBeNull();
  expect(screen.queryByText(/其他账号用户/u)).toBeNull();
  expect(resolveUsers).toHaveBeenCalledExactlyOnceWith("personal_account", ["7123456789"]);
});

describe("Lark substitute rule list editors", () => {
  test("adds one audience list with conversation, user, and bot types", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <LarkSubstituteAudienceRuleListEditor
        label="用户/群白名单"
        hint="必须命中"
        ruleGroups={[]}
        appId="cli_test"
        users={[]}
        chats={[]}
        resolveUsers={vi.fn()}
        resolveChats={vi.fn()}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "添加名单" }));
    const ruleGroups = onChange.mock.calls[0]?.[0];
    expect(ruleGroups).toHaveLength(1);

    rerender(
      <LarkSubstituteAudienceRuleListEditor
        label="用户/群白名单"
        hint="必须命中"
        ruleGroups={ruleGroups}
        appId="cli_test"
        users={[]}
        chats={[]}
        resolveUsers={vi.fn()}
        resolveChats={vi.fn()}
        onChange={onChange}
      />,
    );
    const conversationType = screen.getByRole("combobox", { name: "会话范围类型" });
    expect(screen.getByRole("option", { name: "群" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "群 AI 分类" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "群名称正则表达式" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "私聊" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "机器人" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "全部群" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "全部（群+用户+机器人）" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "全部用户" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "用户名称" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "用户邮箱" })).toBeNull();
    expect(screen.getByRole("option", { name: "用户 open_id" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "机器人 app_id" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "机器人名称" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "全部机器人" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "全部（机器人+用户）" })).toBeTruthy();

    fireEvent.change(conversationType, { target: { value: "group_ai_category" } });
    const changedGroups = onChange.mock.calls.at(-1)?.[0];
    expect(changedGroups[0].conversationRules[0]).toMatchObject({
      type: "group_ai_category",
      description: "",
    });
  });

  test("adds independent message rows with a regex matcher by default", () => {
    const onChange = vi.fn();
    render(
      <LarkSubstituteMessageRuleListEditor
        label="消息白名单"
        hint="命中即处理"
        rules={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "添加规则" }));
    expect(onChange.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ type: "regex", pattern: "" }),
    ]);
  });

  test("shows extraction settings and preserves the path when changing static matchers", () => {
    const onChange = vi.fn();
    render(
      <LarkSubstituteMessageRuleListEditor
        label="消息白名单"
        hint="命中即处理"
        rules={[
          {
            id: "field",
            type: "regex",
            pattern: "ots",
            input: { type: "raw_message", path: "message.content.text" },
          },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("combobox", { name: "取值方式" })).toHaveProperty(
      "value",
      "raw_message",
    );
    expect(
      screen.getByPlaceholderText("例如：message.content、message_content.text 或 message_text"),
    ).toHaveProperty("value", "message.content.text");
    fireEvent.change(screen.getByRole("combobox", { name: "匹配方式" }), {
      target: { value: "equals" },
    });
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        type: "equals",
        input: { type: "raw_message", path: "message.content.text" },
      }),
    ]);
    fireEvent.change(
      screen.getByPlaceholderText("例如：message.content、message_content.text 或 message_text"),
      {
        target: { value: "message.message_id" },
      },
    );
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        input: { type: "raw_message", path: "message.message_id" },
      }),
    ]);
    fireEvent.change(screen.getByRole("combobox", { name: "匹配方式" }), {
      target: { value: "ai" },
    });
    expect(onChange.mock.lastCall?.[0][0]).not.toHaveProperty("input");
  });

  test("defaults legacy static rules to message text and can choose raw fields", () => {
    const onChange = vi.fn();
    render(
      <LarkSubstituteMessageRuleListEditor
        label="消息黑名单"
        hint="命中即拒绝"
        rules={[{ id: "body", type: "contains", value: "支付" }]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("combobox", { name: "取值方式" })).toHaveProperty(
      "value",
      "message_text",
    );
    expect(
      screen.queryByPlaceholderText("例如：message.content、message_content.text 或 message_text"),
    ).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "取值方式" }), {
      target: { value: "raw_message" },
    });
    expect(onChange).toHaveBeenLastCalledWith([
      {
        id: "body",
        type: "contains",
        value: "支付",
        input: { type: "raw_message", path: "message_content" },
      },
    ]);
  });

  test("requires a host update before exposing field extraction on an older host", () => {
    render(
      <LarkSubstituteMessageRuleListEditor
        label="消息白名单"
        hint="命中即处理"
        rules={[{ id: "a", type: "contains", value: "x" }]}
        inputSupported={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "取值方式" })).toBeNull();
    expect(screen.getByText(/更新 Paseo daemon 后可从原始消息字段取值/u)).not.toBeNull();
  });

  test("selects a user whitelist entry from the current bot contact directory", () => {
    const onChange = vi.fn();
    render(
      <LarkSubstituteAudienceRuleListEditor
        label="用户/群白名单"
        hint="必须命中"
        ruleGroups={[
          {
            id: "list-1",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [
              {
                id: "user-1",
                type: "user_name",
                name: "",
                openId: null,
                email: null,
              },
            ],
          },
        ]}
        appId="cli_test"
        users={[
          {
            appId: "cli_test",
            openId: "ou_alice",
            displayName: "张三",
            email: "alice@example.com",
            updatedAt: "2026-09-07T00:00:00.000Z",
          },
          {
            appId: "cli_other",
            openId: "ou_other",
            displayName: "其他机器人联系人",
            email: "other@example.com",
            updatedAt: "2026-09-07T00:00:00.000Z",
          },
        ]}
        chats={[]}
        resolveUsers={vi.fn()}
        resolveChats={vi.fn()}
        onChange={onChange}
      />,
    );

    expect(
      screen.getByRole("option", { name: "张三（alice@example.com，ou_alice）" }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: /其他机器人联系人/u })).toBeNull();

    fireEvent.change(screen.getByRole("combobox", { name: "从通讯录选择用户" }), {
      target: { value: "ou_alice" },
    });

    expect(onChange).toHaveBeenCalledWith([
      {
        id: "list-1",
        conversationRules: [{ id: "private", type: "private" }],
        userRules: [
          {
            id: "user-1",
            type: "user_name",
            openId: "ou_alice",
            name: "张三",
            email: "alice@example.com",
          },
        ],
      },
    ]);
  });

  test("stores an open_id after searching a local contact by email", () => {
    const onChange = vi.fn();
    render(
      <LarkSubstituteAudienceRuleListEditor
        label="用户/群白名单"
        hint="必须命中"
        ruleGroups={[
          {
            id: "list-1",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [
              {
                id: "user-1",
                type: "user_open_id",
                openId: "",
                name: null,
                email: null,
              },
            ],
          },
        ]}
        appId="cli_test"
        users={[
          {
            appId: "cli_test",
            openId: "ou_alice",
            displayName: "张三",
            email: "alice@example.com",
            updatedAt: "2026-09-07T00:00:00.000Z",
          },
        ]}
        chats={[]}
        resolveUsers={vi.fn()}
        resolveChats={vi.fn()}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("输入用户名、邮箱或用户 ID，从飞书搜索"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "从飞书搜索" }));

    expect(onChange).toHaveBeenCalledWith([
      {
        id: "list-1",
        conversationRules: [{ id: "private", type: "private" }],
        userRules: [
          {
            id: "user-1",
            type: "user_open_id",
            openId: "ou_alice",
            name: "张三",
            email: "alice@example.com",
          },
        ],
      },
    ]);
  });

  test("searches Feishu by user name and stores the returned open_id", async () => {
    const onChange = vi.fn();
    const resolveUsers = vi.fn(async () => [
      {
        appId: "cli_test",
        openId: "ou_remote",
        displayName: "远程用户",
        email: "remote@example.com",
        updatedAt: "2026-09-07T00:00:00.000Z",
      },
    ]);
    render(
      <LarkSubstituteAudienceRuleListEditor
        label="用户/群白名单"
        hint="必须命中"
        ruleGroups={[
          {
            id: "list-1",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [
              {
                id: "user-1",
                type: "user_open_id",
                openId: "",
                name: null,
                email: null,
              },
            ],
          },
        ]}
        appId="cli_test"
        users={[]}
        chats={[]}
        resolveUsers={resolveUsers}
        resolveChats={vi.fn()}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("输入用户名、邮箱或用户 ID，从飞书搜索"), {
      target: { value: "远程用户" },
    });
    fireEvent.click(screen.getByRole("button", { name: "从飞书搜索" }));

    await waitFor(() => expect(resolveUsers).toHaveBeenCalledWith("cli_test", ["远程用户"]));
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith([
        expect.objectContaining({
          userRules: [
            expect.objectContaining({
              type: "user_open_id",
              openId: "ou_remote",
              name: "远程用户",
            }),
          ],
        }),
      ]),
    );
  });
});
