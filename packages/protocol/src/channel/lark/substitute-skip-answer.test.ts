import { describe, expect, test } from "vitest";
import {
  LARK_SUBSTITUTE_SKIP_ANSWER,
  parseLarkSubstituteSkipAnswer,
} from "./substitute-skip-answer.js";

describe("parseLarkSubstituteSkipAnswer", () => {
  test("recognizes the legacy tag-only skip reply", () => {
    expect(parseLarkSubstituteSkipAnswer(LARK_SUBSTITUTE_SKIP_ANSWER)).toEqual({ reason: null });
    expect(parseLarkSubstituteSkipAnswer(" \n\t<paseo-no-substitute-answer/>\r\n ")).toEqual({
      reason: null,
    });
  });

  test("extracts a paired-tag reason", () => {
    expect(
      parseLarkSubstituteSkipAnswer(
        "<paseo-no-substitute-answer>命中的是允许规则未匹配：该请求要求执行写操作。</paseo-no-substitute-answer>",
      ),
    ).toEqual({ reason: "命中的是允许规则未匹配：该请求要求执行写操作。" });
  });

  test("keeps multiline reasons from the model", () => {
    expect(
      parseLarkSubstituteSkipAnswer(
        "<paseo-no-substitute-answer>\n命中的是“允许规则未匹配”分支。\n\n- 仅允许读操作\n- 请求要求批量完成归因\n</paseo-no-substitute-answer>",
      ),
    ).toEqual({
      reason: "命中的是“允许规则未匹配”分支。\n\n- 仅允许读操作\n- 请求要求批量完成归因",
    });
  });

  test("accepts reasons in an attribute and treats an empty reason as absent", () => {
    expect(
      parseLarkSubstituteSkipAnswer(
        '<paseo-no-substitute-answer reason="命中拒绝规则：要求作出承诺" />',
      ),
    ).toEqual({ reason: "命中拒绝规则：要求作出承诺" });
    expect(
      parseLarkSubstituteSkipAnswer("<paseo-no-substitute-answer></paseo-no-substitute-answer>"),
    ).toEqual({
      reason: null,
    });
  });

  test.each([
    ["prose before the tag", "<paseo-no-substitute-answer />\n\n这里是答案"],
    ["inline code", "The marker is `<paseo-no-substitute-answer />`."],
    ["fenced code", "```xml\n<paseo-no-substitute-answer />\n```"],
    ["prose with the tag", "普通回答<paseo-no-substitute-answer />"],
    ["an unclosed tag", "<paseo-no-substitute-answer>命中的是允许规则"],
    ["ordinary text", "可以回答"],
  ])("does not treat %s as a skip reply", (_name, message) => {
    expect(parseLarkSubstituteSkipAnswer(message)).toBeNull();
  });
});
