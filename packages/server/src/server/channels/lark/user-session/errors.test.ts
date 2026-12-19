import { expect, it } from "vitest";
import { personalErrorCode, safePersonalError } from "./errors.js";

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

it("explains history sync failures and timeouts without forwarding remote text", () => {
  expect(
    safePersonalError({ code: "LARK_HISTORY_INCOMPLETE", message: "Cookie=session-secret" }),
  ).toBe("部分历史消息未读取成功，请重试；本次未返回完整历史。");
  expect(safePersonalError({ code: "LARK_GATEWAY_STATUS", message: "ticket=secret" })).toBe(
    "飞书网关暂时不可用，请稍后重试。",
  );
  expect(safePersonalError(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe(
    "飞书请求超时，请重试。",
  );
});

it("explains network failures and logs only safe error codes", () => {
  expect(
    safePersonalError(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("ticket=secret"), { code: "ENOTFOUND" }),
      }),
    ),
  ).toBe("无法连接飞书服务，请检查网络后重试。");
  expect(personalErrorCode({ code: "LARK_HISTORY_INCOMPLETE", message: "Cookie=secret" })).toBe(
    "LARK_HISTORY_INCOMPLETE",
  );
  expect(
    personalErrorCode(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("Cookie=secret"), { code: "ECONNRESET" }),
      }),
    ),
  ).toBe("ECONNRESET");
});
