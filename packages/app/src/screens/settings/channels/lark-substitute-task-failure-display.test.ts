import { describe, expect, test } from "vitest";
import {
  larkSubstituteFailureAdvice,
  larkSubstituteFailureStageLabel,
} from "./lark-substitute-task-failure-display";

describe("larkSubstituteFailureAdvice", () => {
  test.each(["话题详情未读取成功，请重试。", "会话详情未读取成功，请重试。"])(
    "identifies history-read failures before Agent creation: %s",
    (error) => {
      expect(larkSubstituteFailureStageLabel("processing", error)).toBe("历史消息读取");
      expect(larkSubstituteFailureAdvice("processing", error)).toBe(
        "历史消息读取失败，请点击“重试任务”；若仍失败，请检查该身份是否能访问源会话或话题。",
      );
    },
  );

  test("retains model advice for other Agent processing errors", () => {
    expect(larkSubstituteFailureStageLabel("processing", "模型不可用")).toBe("Agent 处理");
    expect(larkSubstituteFailureAdvice("processing", "模型不可用")).toContain("Provider");
  });

  test("explains the relay-chat creation permission instead of suggesting message-read permission", () => {
    expect(
      larkSubstituteFailureAdvice(
        "private_scan",
        "飞书用户 OAuth 缺少 im:chat:create_by_user 权限，无法创建替身私聊转发群。",
      ),
    ).toBe(
      "请在飞书开发者后台开通用户身份的 im:chat:create_by_user 权限，点击下方“立即授权”重新授权后，再执行扫描。",
    );
  });
});
