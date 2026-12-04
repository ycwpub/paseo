import { describe, expect, test } from "vitest";
import { getLarkSubstituteRuleListOptions } from "./lark-substitute-rule-list-options";

describe("audience rule list options", () => {
  test("retains all substitute conversation and sender options by default", () => {
    const options = getLarkSubstituteRuleListOptions();
    expect(options.conversation.map((option) => option.value)).toEqual([
      "group",
      "group_ai_category",
      "group_name_regex",
      "private",
      "bot",
      "all_groups",
      "all",
    ]);
    expect(options.user.map((option) => option.value)).toEqual([
      "all_users",
      "user_name",
      "user_open_id",
      "bot_app_id",
      "bot_name",
      "all_bots",
      "all",
    ]);
  });

  test("restricts group processors to group conversations with explicit bot sender options", () => {
    const options = getLarkSubstituteRuleListOptions({ groupOnly: true });
    expect(options.conversation.map((option) => option.value)).toEqual([
      "group",
      "group_ai_category",
      "group_name_regex",
      "all_groups",
    ]);
    expect(options.user.map((option) => option.value)).toEqual([
      "all_users",
      "user_name",
      "user_open_id",
      "bot_app_id",
      "bot_name",
      "all_bots",
      "all",
    ]);
  });
});
