import { describe, expect, test } from "vitest";
import { getLarkSubstituteRuleListOptions } from "./lark-substitute-rule-list-options";

describe("audience rule list options", () => {
  test("retains all substitute conversation and sender options by default", () => {
    const options = getLarkSubstituteRuleListOptions();
    expect(options.conversation.map((option) => option.value)).toEqual([
      "group",
      "group_ai_category",
      "group_name_regex",
      "group_first_message_regex",
      "private",
      "bot",
      "all_groups",
      "all",
      "python",
    ]);
    expect(options.user.map((option) => option.value)).toEqual([
      "all_users",
      "user_name",
      "user_open_id",
      "bot_app_id",
      "bot_name",
      "all_bots",
      "all",
      "python",
    ]);
  });

  test("restricts group processors to group conversations with explicit bot sender options", () => {
    const options = getLarkSubstituteRuleListOptions({ groupOnly: true });
    expect(options.conversation.map((option) => option.value)).toEqual([
      "group",
      "group_ai_category",
      "group_name_regex",
      "group_first_message_regex",
      "all_groups",
      "python",
    ]);
    expect(options.user.map((option) => option.value)).toEqual([
      "all_users",
      "user_name",
      "user_open_id",
      "bot_app_id",
      "bot_name",
      "all_bots",
      "all",
      "python",
    ]);
  });
});
