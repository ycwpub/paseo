import { afterEach, expect, it } from "vitest";
import type { AgentOptionControl } from "@getpaseo/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { formatAgentOptionControl } from "./labels";

afterEach(async () => {
  await i18n.changeLanguage("en");
});

it("翻译功能标题、提示和选项，不修改配置键与值", async () => {
  await i18n.changeLanguage("zh-CN");
  const control: AgentOptionControl = {
    type: "select",
    key: "service_tier",
    label: "Speed",
    tooltip: "Select speed",
    choices: [
      { value: "default", label: "Normal" },
      { value: "priority", label: "Fast" },
      { value: "flex", label: "Flex" },
    ],
    defaultValue: "default",
  };
  const original = structuredClone(control);
  expect(formatAgentOptionControl(control)).toEqual({
    ...control,
    label: "速度",
    tooltip: "选择速度",
    choices: [
      { value: "default", label: "普通" },
      { value: "priority", label: "快速" },
      { value: "flex", label: "Flex" },
    ],
  });
  expect(control).toEqual(original);
  await i18n.changeLanguage("en");
  expect(formatAgentOptionControl(control)).toEqual(control);
});

it.each([
  ["fast_mode", "Fast", "Toggle fast mode", "快速", "切换快速模式"],
  ["plan_mode", "Plan", "Toggle plan mode", "计划", "切换计划模式"],
  ["auto_accept", "Auto Accept", "Auto accept permission prompts", "自动接受", "自动接受权限请求"],
  ["agent", "Agent", "Select Copilot agent", "智能体", "选择 Copilot 智能体"],
  ["fast", "Fast", "Select Cursor fast mode", "快速", "选择 Cursor 快速模式"],
])("翻译功能 %s", async (key, label, tooltip, translated, translatedTooltip) => {
  await i18n.changeLanguage("zh-CN");
  expect(formatAgentOptionControl({ type: "toggle", key, label, tooltip })).toMatchObject({
    key,
    label: translated,
    tooltip: translatedTooltip,
  });
});

it("保留产品功能名和自定义智能体名称", async () => {
  await i18n.changeLanguage("zh-CN");
  const control: AgentOptionControl = {
    type: "select",
    key: "agent",
    label: "Agent",
    choices: [
      { value: "", label: "Default" },
      { value: "reviewer", label: "Muse Code Reviewer" },
      { value: "plan", label: "MyCustomAgent" },
    ],
  };
  expect(formatAgentOptionControl(control)).toMatchObject({
    choices: [
      { value: "", label: "默认" },
      { value: "reviewer", label: "Muse Code Reviewer" },
      { value: "plan", label: "MyCustomAgent" },
    ],
  });
  expect(
    formatAgentOptionControl({ type: "toggle", key: "ultracode", label: "Ultracode" }).label,
  ).toBe("Ultracode");
});
