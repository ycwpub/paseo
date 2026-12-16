import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client";
import { computeScheduleNotification } from "@getpaseo/protocol/schedule/result-notifications";
import { useSessionStore } from "@/stores/session-store";
import {
  scheduleNotificationDraft,
  scheduleNotificationError,
  resetScheduleNotificationIdentity,
} from "@/schedules/schedule-notification-model";
import { ScheduleNotificationFields } from "./schedule-notification-fields";

vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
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
    manageLarkUserIdentity: vi.fn(async () => ({
      accounts: [{ id: "user", name: "个人账号", state: "connected" }],
      chats: [{ id: "123", name: "测试群" }],
      error: null,
    })),
    getLarkChannelStatus: vi.fn(async () => ({
      status: {
        bots: [{ id: "bot", name: "飞书机器人", appId: "app", enabled: true }],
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
