import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client";
import { computeScheduleNotification } from "@getpaseo/protocol/schedule/result-notifications";
import { useSessionStore } from "@/stores/session-store";
import {
  buildScheduleNotification,
  scheduleNotificationDraft,
  scheduleNotificationError,
  resetScheduleNotificationIdentity,
} from "@/schedules/schedule-notification-model";
import { ScheduleNotificationFields } from "./schedule-notification-fields";

vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  for (const host of ["notification-a", "notification-b"])
    useSessionStore.getState().clearSession(host);
});
async function defaultIdentityAction(
  action: Parameters<DaemonClient["manageLarkUserIdentity"]>[0],
): Promise<Record<string, unknown>> {
  switch (action.op) {
    case "list":
      return {
        accounts: [
          {
            id: "user",
            userId: "6709267287976706308",
            name: "个人账号",
            email: "me@example.com",
            state: "connected",
          },
        ],
        chats: [],
        error: null,
      };
    case "chats":
      return {
        accounts: [],
        chats: [{ id: "123", name: "测试群", type: "group" }],
        chatQuery: { complete: true, missingTimeCount: 0, groupsOnly: true },
        error: null,
      };
    case "user_search":
      return {
        accounts: [],
        users: [{ id: "42", name: "张三", email: "zhang@example.com" }],
        error: null,
      };
    case "users":
      return {
        accounts: [],
        users: action.userIds.map((id) => ({ id, name: "个人账号", email: "me@example.com" })),
        error: null,
      };
    case "p2p_chat":
      return {
        accounts: [],
        p2pChat: {
          id: "456",
          name: "",
          type: "private",
          memberCount: 2,
          counterpartId: action.userId,
        },
        error: null,
      };
    case "chat_members":
      return {
        accounts: [],
        users: [
          { id: "42", name: "张三", email: "zhang@example.com" },
          { id: "43", name: "李四", email: "li@example.com" },
        ],
        error: null,
      };
    default:
      return { accounts: [], error: null };
  }
}
function mount(options: { supported?: boolean; targetsSupported?: boolean } = {}) {
  const supported = options.supported ?? true;
  const targetsSupported = options.targetsSupported ?? true;
  const preview = vi.fn(async (input: Parameters<DaemonClient["previewScheduleNotification"]>[0]) =>
    computeScheduleNotification(input.config, input.context),
  );
  const client = {
    manageLarkUserIdentity: vi.fn((action: Parameters<DaemonClient["manageLarkUserIdentity"]>[0]) =>
      defaultIdentityAction(action),
    ),
    getLarkChannelStatus: vi.fn(async () => ({
      status: {
        bots: [
          {
            id: "bot",
            name: "飞书机器人",
            appId: "app",
            enabled: true,
            answerEvaluationEnabled: true,
            answerCardActions: [
              { id: "docs", type: "link", label: "机器人文档", url: "https://example.com/bot" },
            ],
          },
        ],
        directory: {
          chats: [{ chatId: "oc_chat", name: "机器人群", appId: "app" }],
          users: [
            {
              appId: "app",
              openId: "ou_user",
              displayName: "机器人用户",
              email: "bot@example.com",
              updatedAt: "",
            },
          ],
        },
      },
      error: null,
    })),
    manageWecomChannel: vi.fn(async () => ({
      bots: [
        { botKey: "wecom", config: { botId: "wecom-platform", name: "企微机器人", enabled: true } },
      ],
      error: null,
    })),
    previewScheduleNotification: preview,
  };
  for (const host of ["notification-a", "notification-b"]) {
    useSessionStore.getState().initializeSession(host, client as unknown as DaemonClient);
    useSessionStore.getState().updateSessionServerInfo(host, {
      serverId: host,
      hostname: null,
      version: null,
      features: {
        scheduleResultNotifications: supported,
        scheduleNotificationTargets: targetsSupported,
        larkPersonalGroupSearch: true,
        larkPersonalContactSearch: true,
        larkPersonalP2PChat: true,
        larkPersonalChatMembers: true,
      },
    });
  }
  function Harness() {
    const [host, setHost] = useState("notification-a");
    const [draft, setDraft] = useState(scheduleNotificationDraft());
    const switchHost = useCallback(() => {
      setHost("notification-b");
      setDraft(resetScheduleNotificationIdentity(draft));
    }, [draft]);
    const saveAndReopen = useCallback(() => {
      const saved = buildScheduleNotification(draft);
      setDraft(scheduleNotificationDraft(saved));
    }, [draft]);
    return (
      <>
        <ScheduleNotificationFields
          key={host}
          serverId={host}
          draft={draft}
          onChange={setDraft}
          error={scheduleNotificationError(draft)}
          taskName="检查任务"
          size="sm"
        />
        <button type="button" onClick={switchHost}>
          切换主机
        </button>
        <button type="button" onClick={saveAndReopen}>
          保存并重开
        </button>
        <pre data-testid="notification-draft">{JSON.stringify(draft)}</pre>
      </>
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(<Harness />));
  return client;
}
async function choose(label: string, value: string) {
  await page.getByRole("button", { name: new RegExp(`^${label} \\(`) }).click();
  await page.getByRole("button", { name: value, exact: true }).click();
}
async function searchRecipient(query: string) {
  await page.getByPlaceholder("姓名、邮箱、群名称或 ID").fill(query);
  await page.getByRole("button", { name: "查找", exact: true }).click();
}
async function addTarget() {
  await page.getByTestId("schedule-notification-target-add").click();
}
async function doneEditing() {
  await page.getByTestId("schedule-notification-target-done").click();
}

test("adds, edits and deletes multiple targets with group mentions and private chats", async () => {
  await page.viewport(390, 1500);
  const client = mount();
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await choose("会话类型", "群聊");
  await searchRecipient("测试");
  await choose("选择群聊", "测试群");
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("测试群（123）");
  await expect
    .element(page.getByRole("checkbox", { name: "选择 @ 张三", exact: true }))
    .toBeVisible();
  await page.getByRole("checkbox", { name: "选择 @ 张三", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择 @ 李四", exact: true }).click();
  expect(client.manageLarkUserIdentity).toHaveBeenCalledWith(
    expect.objectContaining({ op: "chat_members", accountId: "user", chatId: "123" }),
  );
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"mentions":[{"id":"42","name":"张三"},{"id":"43","name":"李四"}]');
  await doneEditing();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-0"))
    .toHaveTextContent("群聊 · 测试群（123） · @ 张三、李四");
  await addTarget();
  await page.getByRole("button", { name: "发给自己", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("个人账号（me@example.com，自己）");
  await doneEditing();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-1"))
    .toHaveTextContent("私聊 · 个人账号（me@example.com，自己）");
  await page.getByRole("button", { name: "保存并重开", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-0"))
    .toHaveTextContent("群聊 · 测试群（123） · @ 张三、李四");
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-1"))
    .toHaveTextContent("私聊 · 个人账号（me@example.com，自己）");
  await expect.element(page.getByTestId("notification-draft")).toHaveTextContent('"targets":[');
  await page.getByTestId("schedule-notification-target-edit-0").click();
  await page.getByRole("checkbox", { name: "选择 @ 张三", exact: true }).click();
  await doneEditing();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-0"))
    .toHaveTextContent("群聊 · 测试群（123） · @ 李四");
  await page.getByTestId("schedule-notification-target-delete-1").click();
  await expect.element(page.getByTestId("schedule-notification-target-1")).not.toBeInTheDocument();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-0"))
    .toHaveTextContent("群聊 · 测试群（123） · @ 李四");
});

test("previews final-result capture templates and prevents invalid regex submission", async () => {
  const client = mount();
  await choose("结果通知", "微信 · 企业微信机器人");
  await choose("发送身份", "企微机器人");
  await addTarget();
  await page.getByTestId("schedule-notification-recipient").fill("chat");
  await choose("通知条件", "正则匹配时通知");
  await page.getByTestId("schedule-notification-pattern").fill("异常：(?<detail>.+)");
  await choose("通知内容", "自定义模板");
  await page.getByTestId("schedule-notification-template").fill("${taskName}：${groups.detail}");
  await page.getByTestId("schedule-notification-sample").fill("异常：磁盘已满");
  await page.getByRole("button", { name: "试匹配", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-preview-result"))
    .toHaveTextContent("检查任务：磁盘已满");
  expect(client.previewScheduleNotification).toHaveBeenCalledTimes(1);
  await page.getByTestId("schedule-notification-sample").fill("一切正常");
  await page.getByRole("button", { name: "试匹配", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-preview-result"))
    .toHaveTextContent("跳过通知");
  await page.getByTestId("schedule-notification-pattern").fill("(");
  await expect
    .element(page.getByTestId("schedule-notification-error"))
    .toHaveTextContent("正则表达式无效");
  await expect.element(page.getByRole("button", { name: "试匹配", exact: true })).toBeDisabled();
  await choose("结果通知", "不通知");
  await expect.element(page.getByTestId("schedule-notification-targets")).not.toBeInTheDocument();
});
test("old host displays capability gate without loading identities", () => {
  const client = mount({ supported: false });
  expect(client.manageWecomChannel).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("当前主机不支持结果通知");
});
test("host without target capability asks to update", () => {
  const client = mount({ supported: true, targetsSupported: false });
  expect(client.manageWecomChannel).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("当前主机不支持多通知方结果通知");
});

test("searches users by name or email, shows name and email and opens a P2P chat", async () => {
  const client = mount();
  client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "user_search")
      return {
        accounts: [],
        users: [
          {
            id: "6709267287976706308",
            name: "袁昌旺",
            email: "yuanchangwang.allen@bytedance.com",
          },
        ],
        error: null,
      };
    if (action.op === "p2p_chat")
      return {
        accounts: [],
        p2pChat: {
          id: "6709277967958147336",
          name: "",
          type: "private",
          memberCount: 2,
          counterpartId: action.userId,
        },
        error: null,
      };
    return defaultIdentityAction(action);
  });
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await searchRecipient("yuanchangwang.allen@bytedance.com");
  await choose("选择用户", "袁昌旺");
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("袁昌旺（yuanchangwang.allen@bytedance.com）");
  expect(client.manageLarkUserIdentity).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "user_search",
      accountId: "user",
      queries: ["yuanchangwang.allen@bytedance.com"],
    }),
  );
});

test("sends to self without entering a user ID", async () => {
  const client = mount();
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await page.getByRole("button", { name: "发给自己", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("个人账号（me@example.com，自己）");
  await expect.element(page.getByTestId("notification-draft")).toHaveTextContent('"chatId":"456"');
  expect(client.manageLarkUserIdentity).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "p2p_chat",
      accountId: "user",
      userId: "6709267287976706308",
    }),
  );
});

test("shows partial search failures without blocking selectable results and reports empty searches", async () => {
  const client = mount();
  client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "chats")
      return { accounts: [], chats: [], error: "飞书网关请求失败，请稍后重试。" };
    if (action.op === "user_search")
      return {
        accounts: [],
        users: [{ id: "42", name: "张三", email: "zhang@example.com" }],
        error: null,
      };
    return defaultIdentityAction(action);
  });
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await searchRecipient("张三");
  await expect
    .element(page.getByText("群聊搜索失败：飞书网关请求失败，请稍后重试。", { exact: true }))
    .toBeVisible();
  await choose("选择用户", "张三");
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("张三（zhang@example.com）");
  client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "chats")
      return { accounts: [], chats: [], error: "飞书网关请求失败，请稍后重试。" };
    if (action.op === "user_search")
      return {
        accounts: [],
        users: [],
        error: "联系人搜索失败，请重试；若登录已失效，请重新扫码。",
      };
    return defaultIdentityAction(action);
  });
  await searchRecipient("无结果");
  await expect
    .element(page.getByTestId("schedule-notification-recipient-error"))
    .toHaveTextContent("群聊搜索失败：飞书网关请求失败，请稍后重试。；联系人搜索失败");
});

test("keeps partial group matches and explains that only part of them are shown", async () => {
  const client = mount();
  client.manageLarkUserIdentity.mockImplementation(async (action) => {
    if (action.op === "chats")
      return {
        accounts: [],
        chats: [{ id: "123", name: "袁昌旺的群", type: "group" }],
        chatQuery: { complete: false, missingTimeCount: 0, groupsOnly: true },
        error: null,
      };
    if (action.op === "user_search")
      return {
        accounts: [],
        users: [{ id: "42", name: "袁昌旺", email: "yuan@example.com" }],
        error: null,
      };
    return defaultIdentityAction(action);
  });
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await choose("会话类型", "群聊");
  await searchRecipient("袁");
  await expect
    .element(
      page.getByText("匹配的群聊较多，仅显示部分结果，请输入更完整的群名称缩小搜索范围。", {
        exact: true,
      }),
    )
    .toBeVisible();
  await choose("选择群聊", "袁昌旺的群");
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("袁昌旺的群（123）");
});

test("configures bot and WeCom private/group targets", async () => {
  await page.viewport(390, 1500);
  mount();
  await choose("结果通知", "飞书 · 机器人身份");
  await choose("发送身份", "飞书机器人");
  await addTarget();
  await choose("选择用户", "机器人用户（bot@example.com）");
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"chatId":"ou_user"');
  await doneEditing();
  await addTarget();
  await choose("会话类型", "群聊");
  await choose("选择群聊", "机器人群");
  await page.getByRole("checkbox", { name: "选择 @ 机器人用户", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-1"))
    .toHaveTextContent("群聊 · 机器人群 · @ 机器人用户");
  await page.getByRole("button", { name: "保存并重开", exact: true }).click();
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"mentions":[{"id":"ou_user","name":"机器人用户"}]');
  await choose("结果通知", "微信 · 企业微信机器人");
  await choose("发送身份", "企微机器人");
  await addTarget();
  await page.getByTestId("schedule-notification-recipient").fill("userid-1");
  await doneEditing();
  await addTarget();
  await choose("会话类型", "群聊");
  await page.getByTestId("schedule-notification-recipient").fill("chatid-1");
  await doneEditing();
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"chatId":"chatid-1"');
  await page.getByRole("button", { name: "保存并重开", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-0"))
    .toHaveTextContent("私聊 · userid-1");
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-1"))
    .toHaveTextContent("群聊 · chatid-1");
});

test("inherits bot card policy and preserves card draft across identity switches", async () => {
  await page.viewport(390, 1300);
  mount();
  await choose("结果通知", "飞书 · 机器人身份");
  await choose("发送身份", "飞书机器人");
  const evaluation = page.getByRole("checkbox", { name: "回答完成后生成评价卡片" });
  await expect.element(evaluation).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByText("沿用发送机器人：机器人文档", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "添加语音", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "本任务自定义", exact: true }).click();
  await page.getByRole("textbox", { name: "按钮 1 名称", exact: true }).fill("任务文档");
  await choose("结果通知", "飞书 · 用户身份");
  await expect
    .element(page.getByRole("checkbox", { name: "回答完成后生成评价卡片" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"answerEvaluationEnabled":null');
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"label":"任务文档"');
  await choose("结果通知", "飞书 · 机器人身份");
  await choose("发送身份", "飞书机器人");
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("任务文档");
  await evaluation.click();
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"answerEvaluationEnabled":false');
});

test("desktop form keeps the selected recipient label and saved card edits after reopen", async () => {
  await page.viewport(1280, 900);
  mount();
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await choose("会话类型", "群聊");
  await searchRecipient("测试");
  await choose("选择群聊", "测试群");
  await expect
    .element(page.getByTestId("schedule-notification-recipient-label"))
    .toHaveTextContent("测试群（123）");
  await page.getByRole("button", { name: "保存并重开", exact: true }).click();
  await expect
    .element(page.getByTestId("schedule-notification-target-summary-0"))
    .toHaveTextContent("群聊 · 测试群（123）");
  await choose("结果通知", "飞书 · 机器人身份");
  await choose("发送身份", "飞书机器人");
  await addTarget();
  await choose("会话类型", "群聊");
  await choose("选择群聊", "机器人群");
  await page.getByRole("button", { name: "本任务自定义", exact: true }).click();
  await page.getByRole("textbox", { name: "按钮 1 名称", exact: true }).fill("桌面文档");
  await page.getByRole("button", { name: "保存并重开", exact: true }).click();
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"chatId":"oc_chat"');
  await expect
    .element(page.getByRole("textbox", { name: "按钮 1 名称", exact: true }))
    .toHaveValue("桌面文档");
});

test("host changes clear identity and targets but preserve rule draft", async () => {
  await page.viewport(390, 1200);
  mount();
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await addTarget();
  await page.getByRole("button", { name: "发给自己", exact: true }).click();
  await page.getByTestId("schedule-notification-pattern").fill("error");
  await page.getByRole("button", { name: "切换主机", exact: true }).click();
  await expect.element(page.getByTestId("notification-draft")).toHaveTextContent('"identityId":""');
  await expect.element(page.getByTestId("notification-draft")).toHaveTextContent('"targets":[]');
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"pattern":"error"');
});
