import { describe, expect, it } from "vitest";
import {
  evaluateScheduleNotification,
  validateScheduleNotification,
} from "./result-notification-rules.js";

const config = {
  destination: { channel: "wecom" as const, botId: "bot", chatId: "chat" },
  condition: "matches" as const,
  pattern: "异常：(?<detail>.+)",
  flags: "s",
  content: "template" as const,
  template: "任务 ${taskName}：${groups.detail} (${1})",
};
const context = {
  taskName: "巡检",
  result: "异常：磁盘剩余 3GB",
  status: "succeeded" as const,
  error: "",
};

describe("schedule result notification rules", () => {
  it("renders the first match and named capture groups", async () => {
    expect(await evaluateScheduleNotification(config, context)).toMatchObject({
      shouldNotify: true,
      text: "任务 巡检：磁盘剩余 3GB (磁盘剩余 3GB)",
      match: "异常：磁盘剩余 3GB",
      captures: ["磁盘剩余 3GB"],
    });
  });
  it("skips unmatched results and supports inverted conditions", async () => {
    expect(
      (await evaluateScheduleNotification(config, { ...context, result: "正常" })).shouldNotify,
    ).toBe(false);
    expect(
      await evaluateScheduleNotification(
        { ...config, condition: "does-not-match", template: "${result}/${match}/${9}" },
        { ...context, result: "正常" },
      ),
    ).toMatchObject({ shouldNotify: true, text: "正常//" });
  });
  it("supports full output without a pattern and skips empty text", async () => {
    const full = {
      ...config,
      condition: "always" as const,
      pattern: "",
      content: "result" as const,
    };
    expect((await evaluateScheduleNotification(full, context)).text).toBe(context.result);
    expect(
      (await evaluateScheduleNotification(full, { ...context, result: "" })).shouldNotify,
    ).toBe(false);
  });
  it("supports flags, multiline results and match content", async () => {
    expect(
      await evaluateScheduleNotification(
        { ...config, pattern: "^ERROR: (.+)$", flags: "im", content: "match" },
        { ...context, result: "ok\nerror: failed\nend" },
      ),
    ).toMatchObject({ text: "error: failed" });
  });
  it.each([
    { pattern: "(" },
    { flags: "g" },
    { flags: "ii" },
    { template: "${unknown}" },
    { pattern: "" },
  ])("rejects invalid configuration %j", (patch) => {
    expect(() => validateScheduleNotification({ ...config, ...patch })).toThrow();
  });
  it("does not reuse regex state across runs", async () => {
    expect(await evaluateScheduleNotification(config, context)).toEqual(
      await evaluateScheduleNotification(config, context),
    );
  });
  it("bounds catastrophic regex execution", async () => {
    await expect(
      evaluateScheduleNotification(
        { ...config, pattern: "^(a+)+$" },
        { ...context, result: "a".repeat(10000) + "!" },
      ),
    ).rejects.toThrow(/超时/);
  });
});
