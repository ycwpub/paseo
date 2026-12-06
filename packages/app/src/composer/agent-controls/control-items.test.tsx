// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComposerOptionControls } from "@/agent-controls/option-controls";
import { i18n } from "@/i18n/i18next";
import { resolveComposerControlPresentation } from "./layout";
import { useAgentControlItems } from "./control-items";

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

it.each(["toolbar", "sheet"] as const)(
  "%s 功能随语言切换重新渲染，选择回传原始键和值",
  async (surface) => {
    const onSetOption = vi.fn();
    const optionControls: ComposerOptionControls = {
      controls: [
        {
          type: "select",
          key: "service_tier",
          label: "Speed",
          tooltip: "Select speed",
          choices: [
            { value: "default", label: "Normal" },
            { value: "priority", label: "Fast" },
          ],
        },
        { type: "toggle", key: "plan_mode", label: "Plan", tooltip: "Toggle plan mode" },
      ],
      options: { service_tier: "priority", plan_mode: false },
      onSetOption,
    };
    const original = structuredClone(optionControls.controls);
    await i18n.changeLanguage("zh-CN");
    const view = renderHook(() =>
      useAgentControlItems({
        surface,
        presentation: resolveComposerControlPresentation("full"),
        thinking: null,
        optionControls,
      }),
    );
    expect(view.result.current.features[0]).toMatchObject({
      title: "速度",
      tooltip: "选择速度",
      value: "priority",
      choices: [
        { value: "default", label: "普通" },
        { value: "priority", label: "快速" },
      ],
    });
    expect(view.result.current.features[1]).toMatchObject({
      title: "计划",
      tooltip: "切换计划模式",
      value: false,
    });
    const [speedControl, planControl] = view.result.current.features;
    if (speedControl.type !== "select" || planControl.type !== "toggle") {
      throw new Error("Expected select and toggle controls");
    }
    speedControl.onChange("priority");
    planControl.onChange(true);
    expect(onSetOption.mock.calls).toEqual([
      ["service_tier", "priority"],
      ["plan_mode", true],
    ]);
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(view.result.current.features[0]).toMatchObject({
      title: "Speed",
      tooltip: "Select speed",
      value: "priority",
      choices: [
        { value: "default", label: "Normal" },
        { value: "priority", label: "Fast" },
      ],
    });
    expect(optionControls.controls).toEqual(original);
  },
);
