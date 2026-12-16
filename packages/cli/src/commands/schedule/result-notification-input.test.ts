import { expect, it } from "vitest";
import { parseResultNotificationOption } from "./result-notification-input.js";

it("preserves omitted configuration and explicitly disables with none", () => {
  expect(parseResultNotificationOption()).toBeUndefined();
  expect(parseResultNotificationOption("none")).toBeNull();
});
it("validates JSON and rules before sending", () => {
  const config = {
    destination: { channel: "wecom", botId: "b", chatId: "c" },
    condition: "matches",
    pattern: "error",
    content: "template",
    template: "${match}",
  };
  expect(parseResultNotificationOption(JSON.stringify(config))).toEqual(config);
  expect(() => parseResultNotificationOption("bad JSON")).toThrow("JSON");
  expect(() => parseResultNotificationOption(JSON.stringify({ ...config, pattern: "(" }))).toThrow(
    "正则表达式无效",
  );
});
