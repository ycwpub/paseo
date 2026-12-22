/**
 * @vitest-environment jsdom
 */
/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Test harness passes inline model values and native control callbacks. */
import React, { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ModelConfigBox } from "./model-config-box";
import type { ModelConfigPatch, ModelConfigValue } from "./model-config-value";

const state = vi.hoisted(() => ({
  scenarios: [] as unknown[],
  entries: [] as unknown[],
}));

const { theme } = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
    borderRadius: { md: 6, lg: 8, full: 9999 },
    borderWidth: { 1: 1 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontFamily: { mono: "monospace" },
    fontWeight: { normal: "400", medium: "500", semibold: "600" },
    opacity: { 50: 0.5 },
    colors: {
      foreground: "#000",
      foregroundMuted: "#666",
      surface1: "#fff",
      surface2: "#eee",
      surface3: "#ddd",
      border: "#ccc",
      borderAccent: "#999",
      accent: "#00f",
      accentForeground: "#fff",
      destructive: "#f00",
      destructiveForeground: "#fff",
      statusSuccess: "#0a0",
      statusWarning: "#aa0",
      statusDanger: "#a00",
    },
  },
}));

vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: ReactNode }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    value,
    onChangeText,
    editable,
    testID,
    accessibilityLabel,
  }: {
    initialValue?: string;
    value?: string;
    onChangeText: (value: string) => void;
    editable?: boolean;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      data-testid={testID}
      defaultValue={initialValue}
      value={value}
      disabled={editable === false}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
    disabled,
    placeholder,
    testID,
  }: {
    label: string;
    value?: string | null;
    options: { id?: string; value: string; label: string }[];
    onChange: (value: string) => void;
    disabled?: boolean;
    placeholder?: string;
    testID?: string;
  }) => (
    <label>
      {label}
      <select
        aria-label={label}
        data-testid={testID}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.some((option) => option.value === "") ? null : (
          <option value="">{placeholder ?? "请选择"}</option>
        )}
        {options.map((option) => (
          <option key={option.id ?? option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean | null;
    onValueChange?: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <input
      type="checkbox"
      aria-label={accessibilityLabel}
      data-testid={testID}
      checked={value === true}
      disabled={disabled}
      onChange={(event) => onValueChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { modelScenarios: state.scenarios as ModelScenario[] },
    isLoading: false,
    patchConfig: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: state.entries as ProviderSnapshotEntry[],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({
    data: [
      {
        type: "select",
        key: "service_tier",
        label: "Speed",
        defaultValue: "default",
        choices: [
          { value: "default", label: "Normal" },
          { value: "priority", label: "Fast" },
        ],
      },
      { type: "toggle", key: "plan_mode", label: "Plan" },
    ],
    isError: false,
    isLoading: false,
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    listProviderControls: async () => ({ controls: [], options: {}, error: null }),
  }),
  useHostRuntimeIsConnected: () => true,
}));

function BoxHarness({
  initial,
  allowCustomModel,
  entries,
  onPatch,
}: {
  initial: ModelConfigValue;
  allowCustomModel?: boolean;
  entries?: readonly ProviderSnapshotEntry[];
  onPatch?: (patch: ModelConfigPatch) => void;
}) {
  const [value, setValue] = useState<ModelConfigValue>(initial);
  const onChange = (patch: ModelConfigPatch) => {
    onPatch?.(patch);
    setValue({
      provider: patch.provider,
      model: patch.model,
      modelScenarioId: patch.modelScenarioId,
      thinkingOptionId: patch.thinkingOptionId,
      speed: patch.speed,
      planMode: patch.planMode,
      models: patch.models,
    });
  };
  return (
    <>
      <ModelConfigBox
        serverId="host"
        value={value}
        onChange={onChange}
        allowCustomModel={allowCustomModel}
        entries={entries}
      />
      <pre data-testid="value">{JSON.stringify(value)}</pre>
    </>
  );
}

function currentValue(): ModelConfigValue {
  return JSON.parse(screen.getByTestId("value").textContent ?? "{}") as ModelConfigValue;
}

function choose(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}

function priorityInput() {
  return screen.getByTestId("model-config-priority");
}

describe("ModelConfigBox", () => {
  beforeEach(() => {
    state.scenarios = [];
    state.entries = [
      {
        provider: "claude",
        label: "Claude Code",
        enabled: true,
        status: "ready",
        models: [
          {
            provider: "claude",
            id: "m1",
            label: "模型一",
            thinkingOptions: [
              { id: "medium", label: "中" },
              { id: "high", label: "高" },
            ],
          },
          {
            provider: "claude",
            id: "m2",
            label: "模型二",
            thinkingOptions: [
              { id: "medium", label: "中" },
              { id: "high", label: "高" },
            ],
          },
        ],
      },
      {
        provider: "codex",
        label: "Codex",
        enabled: true,
        status: "ready",
        models: [{ provider: "codex", id: "codex-m1", label: "Codex 模型一" }],
      },
    ] satisfies ProviderSnapshotEntry[];
  });

  afterEach(() => {
    cleanup();
  });

  test("adds a custom model after choosing the scenario and model parameters", () => {
    render(<BoxHarness initial={{}} />);
    expect(screen.getByText("模型配置")).toBeTruthy();
    expect(screen.getByTestId("model-config-box-empty").textContent).toBe("尚未添加模型");

    fireEvent.click(screen.getByTestId("model-config-add"));
    expect(screen.queryByTestId("model-config-provider")).toBeNull();
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(screen.getByTestId("model-config-error").textContent).toBe("请选择模型场景");

    choose("model-config-scenario", "custom");
    expect(screen.getByTestId("model-config-provider")).toBeTruthy();
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(screen.getByTestId("model-config-error").textContent).toBe("请选择模型提供方");

    choose("model-config-provider", "claude");
    choose("model-config-model", "m2");
    choose("model-config-thinking", "high");
    choose("model-config-speed", "priority");
    choose("model-config-plan", "true");
    fireEvent.change(priorityInput(), { target: { value: "200" } });
    fireEvent.click(screen.getByTestId("model-config-save"));

    expect(currentValue()).toEqual({
      provider: "claude",
      model: "m2",
      modelScenarioId: null,
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      models: [
        {
          provider: "claude",
          model: "m2",
          priority: 200,
          thinkingOptionId: "high",
          speed: "priority",
          planMode: true,
        },
      ],
    });
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe(
      "Claude Code · 模型二",
    );
    const description = screen.getByTestId("model-config-entry-description-0").textContent;
    expect(description).toContain("优先级 200");
    expect(description).toContain("智能等级 高");
    expect(description).toContain("速度 priority");
    expect(description).toContain("计划模式 开启");
  });

  test("adds, edits and follows live updates for a model scenario entry", () => {
    const daily = {
      id: "daily",
      name: "每日任务",
      provider: "claude",
      model: "m2",
    } as unknown as ModelScenario;
    const review = {
      id: "review",
      name: "代码审查",
      provider: "codex",
      model: "codex-m1",
    } as unknown as ModelScenario;
    state.scenarios = [daily, review];
    const view = render(<BoxHarness initial={{}} />);
    fireEvent.click(screen.getByTestId("model-config-add"));
    choose("model-config-scenario", "daily");
    expect(screen.queryByTestId("model-config-provider")).toBeNull();
    expect(screen.getByTestId("model-config-scenario-summary").textContent).toBe(
      "场景模型：Claude Code · 模型二（100）",
    );
    choose("model-config-thinking", "high");
    choose("model-config-speed", "priority");
    choose("model-config-plan", "false");
    fireEvent.click(screen.getByTestId("model-config-save"));

    expect(currentValue().models).toEqual([
      {
        modelScenarioId: "daily",
        provider: "claude",
        model: "m2",
        priority: 100,
        thinkingOptionId: "high",
        speed: "priority",
        planMode: false,
      },
    ]);
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe("模型场景：每日任务");
    expect(screen.getByTestId("model-config-entry-description-0").textContent).toBe(
      "场景模型：Claude Code · 模型二（100）",
    );
    expect(
      screen.getByText("覆盖参数：智能等级 高 · 速度 priority · 计划模式 关闭 · 优先级 100", {
        exact: true,
      }),
    ).toBeTruthy();

    state.scenarios = [{ ...daily, model: "m1" }, review];
    view.rerender(<BoxHarness initial={{}} />);
    expect(screen.getByTestId("model-config-entry-description-0").textContent).toBe(
      "场景模型：Claude Code · 模型一（100）",
    );

    fireEvent.click(screen.getByTestId("model-config-edit-0"));
    expect((screen.getByTestId("model-config-scenario") as HTMLSelectElement).value).toBe("daily");
    expect(screen.queryByTestId("model-config-provider")).toBeNull();
    choose("model-config-scenario", "review");
    expect(screen.getByTestId("model-config-scenario-summary").textContent).toBe(
      "场景模型：Codex · Codex 模型一（100）",
    );
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(currentValue().models).toEqual([
      {
        modelScenarioId: "review",
        provider: "codex",
        model: "codex-m1",
        priority: 100,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
    ]);
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe("模型场景：代码审查");
  });

  test("edits legacy single-model and scenario fields without losing overrides", () => {
    const daily = {
      id: "daily",
      name: "每日任务",
      provider: "claude",
      model: "m1",
    } as unknown as ModelScenario;
    state.scenarios = [daily];
    render(
      <BoxHarness
        initial={{ provider: "claude", model: "m2", modelScenarioId: "daily", speed: "fast" }}
      />,
    );
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe("模型场景：每日任务");
    fireEvent.click(screen.getByTestId("model-config-edit-0"));
    expect((screen.getByTestId("model-config-scenario") as HTMLSelectElement).value).toBe("daily");
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(currentValue().models).toEqual([
      {
        modelScenarioId: "daily",
        provider: "claude",
        model: "m1",
        priority: 100,
        thinkingOptionId: null,
        speed: "fast",
        planMode: null,
      },
    ]);
  });

  test("removes entries and enforces the maximum list size", () => {
    const many = Array.from({ length: 20 }, (_, index) => ({
      provider: "claude",
      model: `m${index}`,
      priority: 100 + index,
    }));
    const first = render(<BoxHarness initial={{ models: many }} />);
    expect((screen.getByTestId("model-config-add") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("最多添加 20 个模型")).toBeTruthy();
    first.unmount();

    render(
      <BoxHarness
        initial={{
          models: [
            { provider: "claude", model: "m1", priority: 200 },
            { provider: "codex", model: "codex-m1", priority: 100 },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("model-config-remove-0"));
    expect(currentValue().models).toEqual([
      {
        provider: "codex",
        model: "codex-m1",
        priority: 100,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
    ]);
    expect(currentValue().provider).toBe("codex");
    fireEvent.click(screen.getByTestId("model-config-remove-0"));
    expect(currentValue()).toEqual({
      provider: null,
      model: null,
      modelScenarioId: null,
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      models: null,
    });
    expect(screen.getByTestId("model-config-box-empty").textContent).toBe("尚未添加模型");
  });

  test("rejects duplicate models and invalid priorities", () => {
    render(
      <BoxHarness initial={{ models: [{ provider: "claude", model: "m1", priority: 100 }] }} />,
    );
    fireEvent.click(screen.getByTestId("model-config-add"));
    choose("model-config-scenario", "custom");
    choose("model-config-provider", "claude");
    choose("model-config-model", "m1");
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(screen.getByTestId("model-config-error").textContent).toBe("该模型已在列表中");

    choose("model-config-model", "m2");
    fireEvent.change(priorityInput(), { target: { value: "abc" } });
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(screen.getByTestId("model-config-error").textContent).toBe(
      "优先级必须是 0 到 1000000 的整数",
    );

    fireEvent.change(priorityInput(), { target: { value: "50" } });
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(currentValue().models).toEqual([
      {
        provider: "claude",
        model: "m1",
        priority: 100,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
      {
        provider: "claude",
        model: "m2",
        priority: 50,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
    ]);
    expect(currentValue().model).toBe("m2");
  });

  test("supports custom model IDs and default models when allowed", () => {
    const view = render(
      <BoxHarness initial={{ provider: "claude", model: "custom-xyz" }} allowCustomModel />,
    );
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe(
      "Claude Code · custom-xyz",
    );
    fireEvent.click(screen.getByTestId("model-config-edit-0"));
    expect((screen.getByRole("textbox", { name: "自定义模型 ID" }) as HTMLInputElement).value).toBe(
      "custom-xyz",
    );
    choose("model-config-model", "");
    expect(screen.queryByRole("textbox", { name: "自定义模型 ID" })).toBeNull();
    choose("model-config-model", "__custom_model__");
    fireEvent.change(screen.getByRole("textbox", { name: "自定义模型 ID" }), {
      target: { value: "new-custom" },
    });
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(currentValue().models).toEqual([
      {
        provider: "claude",
        model: "new-custom",
        priority: 100,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
    ]);
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe(
      "Claude Code · new-custom",
    );

    fireEvent.click(screen.getByTestId("model-config-edit-0"));
    choose("model-config-model", "");
    fireEvent.click(screen.getByTestId("model-config-save"));
    expect(currentValue()).toEqual({
      provider: "claude",
      model: null,
      modelScenarioId: null,
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      models: null,
    });
    expect(screen.getByTestId("model-config-entry-title-0").textContent).toBe(
      "Claude Code · 未选择模型",
    );
    view.unmount();
  });
});
