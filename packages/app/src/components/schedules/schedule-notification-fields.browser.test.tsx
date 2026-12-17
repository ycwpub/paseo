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
function mount(supported = true) {
  const preview = vi.fn(async (input: Parameters<DaemonClient["previewScheduleNotification"]>[0]) =>
    computeScheduleNotification(input.config, input.context),
  );
  const client = {
    manageLarkUserIdentity: vi.fn(
      async (_action: Parameters<DaemonClient["manageLarkUserIdentity"]>[0]) => ({
        accounts: [{ id: "user", name: "个人账号", state: "connected" }],
        chats: [{ id: "123", name: "测试群", type: "group" }],
        chatQuery: { complete: true, missingTimeCount: 0 },
        error: null,
      }),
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
        directory: { chats: [{ chatId: "oc_chat", name: "机器人群", appId: "app" }] },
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
      features: { scheduleResultNotifications: supported },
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

test("selects each identity and keeps directory selection synchronized with the recipient input", async () => {
  await page.viewport(390, 1100);
  mount();
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await page.getByRole("button", { name: "查找会话", exact: true }).click();
  await choose("接收会话", "测试群");
  await expect.element(page.getByTestId("schedule-notification-recipient")).toHaveValue("123");
  await choose("结果通知", "飞书 · 机器人身份");
  await choose("发送身份", "飞书机器人");
  await choose("接收会话", "机器人群");
  await expect.element(page.getByTestId("schedule-notification-recipient")).toHaveValue("oc_chat");
  await choose("结果通知", "微信 · 企业微信机器人");
  await choose("发送身份", "企微机器人");
  await page.getByTestId("schedule-notification-recipient").fill("wecom-chat");
  await expect
    .element(page.getByTestId("notification-draft"))
    .toHaveTextContent('"chatId":"wecom-chat"');
  await page.getByRole("button", { name: "切换主机", exact: true }).click();
  await expect.element(page.getByTestId("notification-draft")).toHaveTextContent('"identityId":""');
  await expect.element(page.getByTestId("schedule-notification-recipient")).toHaveValue("");
});
test("previews final-result capture templates and prevents invalid regex submission", async () => {
  const client = mount();
  await choose("结果通知", "微信 · 企业微信机器人");
  await choose("发送身份", "企微机器人");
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
  await expect.element(page.getByTestId("schedule-notification-recipient")).not.toBeInTheDocument();
});
test("old host displays capability gate without loading identities", () => {
  const client = mount(false);
  expect(client.manageWecomChannel).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("当前主机不支持结果通知");
});

test("searches private names in the complete directory and filters cached results", async () => {
  const client = mount();
  client.manageLarkUserIdentity.mockImplementation(async () => ({
    accounts: [{ id: "user", name: "个人账号", state: "connected" }],
    chats: [
      { id: "456", name: "张三", type: "private" },
      { id: "123", name: "测试群", type: "group" },
    ],
    chatQuery: { complete: true, missingTimeCount: 0 },
    error: null,
  }));
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await page.getByPlaceholder("会话名称关键词").fill("张三");
  await page.getByRole("button", { name: "查找会话", exact: true }).click();
  expect(client.manageLarkUserIdentity).toHaveBeenCalledWith(
    expect.objectContaining({ op: "chats", accountId: "user", background: true }),
  );
  expect(
    client.manageLarkUserIdentity.mock.calls
      .filter(([action]) => action.op === "chats")
      .every(([action]) => !("query" in action)),
  ).toBe(true);
  await choose("接收会话", "张三");
  await expect.element(page.getByTestId("schedule-notification-recipient")).toHaveValue("456");
  await page.getByPlaceholder("会话名称关键词").fill("123");
  await choose("接收会话", "测试群");
  expect(
    client.manageLarkUserIdentity.mock.calls.filter(([action]) => action.op === "chats"),
  ).toHaveLength(1);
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

test("desktop form shows directory progress and keeps saved card edits after reopen", async () => {
  await page.viewport(1280, 900);
  const client = mount();
  let chatCalls = 0;
  client.manageLarkUserIdentity.mockImplementation(
    async (action: Parameters<DaemonClient["manageLarkUserIdentity"]>[0]) => {
      if (action.op === "chats") chatCalls += 1;
      if (action.op === "chats" && chatCalls === 1) {
        return {
          accounts: [{ id: "user", name: "个人账号", state: "connected" }],
          chats: [],
          chatQuery: {
            complete: false,
            queryId: "q1",
            missingTimeCount: 0,
            progress: { stage: "feed", pages: 2, discovered: 3, processed: 0, total: 0 },
          },
          error: null,
        };
      }
      return {
        accounts: [{ id: "user", name: "个人账号", state: "connected" }],
        chats: [{ id: "123", name: "测试群", type: "group" }],
        chatQuery: { complete: true, missingTimeCount: 0 },
        error: null,
      };
    },
  );
  await choose("结果通知", "飞书 · 用户身份");
  await choose("发送身份", "个人账号 · 已连接");
  await page.getByRole("button", { name: "查找会话", exact: true }).click();
  await expect
    .element(page.getByText("正在读取目录：2 页，已发现 3 个会话。", { exact: true }))
    .toBeVisible();
  await choose("接收会话", "测试群");
  await expect.element(page.getByTestId("schedule-notification-recipient")).toHaveValue("123");
  await choose("结果通知", "飞书 · 机器人身份");
  await choose("发送身份", "飞书机器人");
  await choose("接收会话", "机器人群");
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
