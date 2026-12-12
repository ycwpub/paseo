import { expect, it } from "vitest";
import { safePersonalError } from "./errors.js";

it("explains pagination failure without suggesting that a connected account must log in again", () => {
  expect(
    safePersonalError({ code: "LARK_CHAT_PAGINATION", message: "Cookie=session-secret" }),
  ).toBe("个人会话列表分页失败，请重试；本次未返回完整列表。");
});

it("explains incomplete chat details without exposing remote response text", () => {
  expect(safePersonalError({ code: "LARK_CHAT_INCOMPLETE", message: "ticket=secret" })).toBe(
    "部分个人会话详情未读取成功，请重试；本次未返回完整列表。",
  );
});

it("keeps unknown remote errors private", () => {
  expect(safePersonalError({ code: "UNKNOWN", message: "Cookie=session-secret" })).toBe(
    "个人账号操作失败，请重试；若登录已失效，请重新扫码。",
  );
});
