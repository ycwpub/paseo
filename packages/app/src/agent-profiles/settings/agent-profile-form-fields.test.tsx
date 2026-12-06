// @vitest-environment jsdom
import React, { useCallback } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { openAgentProfileForm } from "../internal/profile-form-model";
import { AgentProfileFormFields } from "./agent-profile-form-fields";

interface TestOption {
  value: string;
  label: string;
}

interface TestSelectProps {
  testID?: string;
  selectedDisplay?: { label: string } | null;
  options: TestOption[];
  onChange: (value: string, display: { label: string }) => void;
}

function TestOptionButton({
  option,
  onChange,
}: {
  option: TestOption;
  onChange: TestSelectProps["onChange"];
}) {
  const handleClick = useCallback(
    () => onChange(option.value, { label: option.label }),
    [onChange, option.label, option.value],
  );
  return (
    <button type="button" onClick={handleClick}>
      {option.label}
    </button>
  );
}

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [], refresh: vi.fn() }),
}));
vi.mock("@/components/combined-model-selector", () => ({ CombinedModelSelector: () => null }));
vi.mock("../internal/agent-profile-glyph", () => ({ AgentProfileGlyph: () => null }));
vi.mock("./agent-profile-appearance-field", () => ({ AgentProfileIconButton: () => null }));
vi.mock("@/components/ui/select-field", () => ({
  SelectFieldTrigger: () => null,
  SelectField: ({ testID, selectedDisplay, options, onChange }: TestSelectProps) => (
    <div data-testid={testID}>
      <span>{selectedDisplay?.label}</span>
      {options.map((option) => (
        <TestOptionButton key={option.value} option={option} onChange={onChange} />
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    options,
    onValueChange,
  }: {
    options: TestOption[];
    onValueChange: (value: string) => void;
  }) => (
    <div>
      {options.map((option) => (
        <TestOptionButton key={option.value} option={option} onChange={onValueChange} />
      ))}
    </div>
  ),
}));

beforeEach(() => vi.stubGlobal("React", React));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

it("表单打开期间切换中英，模式、思考和摘要刷新且保存 ID 不变", async () => {
  const entries = [
    {
      provider: "claude",
      enabled: true,
      label: "Claude Code",
      modes: [
        { id: "vendor-plan", label: "Plan Mode" },
        { id: "vendor-auto", label: "Auto-review" },
      ],
      defaultModeId: "vendor-plan",
      models: [
        {
          id: "opus",
          label: "Opus",
          isDefault: true,
          thinkingOptions: [
            { id: "vendor-low", label: "Low" },
            { id: "vendor-high", label: "High" },
          ],
        },
      ],
    },
  ] as ProviderSnapshotEntry[];
  // Open in Chinese to catch translated labels cached inside the form model.
  await i18n.changeLanguage("zh-CN");
  const model = openAgentProfileForm({
    mode: "create",
    seed: { provider: "claude", name: "Test" },
    entries,
  });
  const view = render(
    <AgentProfileFormFields serverId="test" model={model} state={model.getState()} />,
  );
  expect(view.getByTestId("agent-profile-mode-field").textContent).toContain("计划模式");
  fireEvent.click(view.getByRole("button", { name: "自动审核" }));
  fireEvent.click(view.getByRole("button", { name: "高" }));
  expect(model.getState().submitValue).toMatchObject({
    modeId: "vendor-auto",
    thinkingOptionId: "vendor-high",
  });
  view.rerender(<AgentProfileFormFields serverId="test" model={model} state={model.getState()} />);
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  expect(view.getByTestId("agent-profile-mode-field").textContent).toContain("Auto-review");
  expect(view.getByRole("button", { name: "High" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "自动审核" })).toBeNull();
  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  expect(view.getByRole("button", { name: "自动审核" })).toBeTruthy();
  expect(model.getState().submitValue).toMatchObject({
    modeId: "vendor-auto",
    thinkingOptionId: "vendor-high",
  });
  model.close();
});
