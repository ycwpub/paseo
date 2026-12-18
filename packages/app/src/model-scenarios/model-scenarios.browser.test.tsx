import React, { useCallback, useState, useSyncExternalStore } from "react";
import { ScrollView } from "react-native";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { ModelScenarioEditor } from "./model-scenario-editor";
import { ModelScenarioList } from "./model-scenario-list";
import {
  LarkCommandTargetFields,
  LarkCommandTargetPreview,
} from "@/screens/settings/channels/lark-command-target-fields";
import {
  openLarkCommandForm,
  buildLarkCommandInput,
} from "@/screens/settings/channels/lark-command-form";

const state = vi.hoisted(() => ({
  config: { modelScenarios: [] as ModelScenario[] },
  listeners: new Set<() => void>(),
  navigate: undefined as ((route: string) => void) | undefined,
  push: vi.fn(),
  patch: vi.fn(),
  references: false,
  bots: false,
  secondCommand: false,
}));
const harnessStyle = {
  padding: 24,
  maxWidth: 920,
  height: "100vh",
  display: "flex",
  flexDirection: "column" as const,
  boxSizing: "border-box" as const,
};
const taskStyle = { padding: 24 };
const scrollStyle = { flex: 1 };
vi.mock("expo-router", () => ({ router: { push: state.push } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "created" }));
vi.mock("@/runtime/host-features", async (original) => ({
  ...(await original<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => true,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => {
          state.listeners.delete(listener);
        };
      },
      () => state.config,
    ),
    isLoading: false,
    patchConfig: state.patch,
  }),
}));
const entries = [
  {
    provider: "claude",
    label: "Claude Code",
    enabled: true,
    status: "ready",
    models: [
      {
        id: "m1",
        label: "模型一",
        thinkingOptions: [
          { id: "medium", label: "中" },
          { id: "high", label: "高" },
        ],
      },
      {
        id: "m2",
        label: "模型二",
        thinkingOptions: [
          { id: "medium", label: "中" },
          { id: "high", label: "高" },
        ],
      },
    ],
    modes: [],
  },
] as unknown as ProviderSnapshotEntry[];
entries.push({ ...entries[0], provider: "codex", label: "Codex" });
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries, isLoading: false, error: null }),
}));
vi.mock("@/hooks/use-assistants", () => ({
  useAssistants: () => ({ assistants: [{ id: "assistant-id", name: "日报助手" }] }),
}));
vi.mock("@/hooks/use-teams", () => ({
  useTeams: () => ({ teams: [{ id: "team-id", name: "日报团队" }] }),
}));
vi.mock("@/runtime/host-runtime", () => {
  const client = {
    listProviderControls: async ({ provider }: { provider: string }) => ({
      controls:
        provider === "codex"
          ? [
              {
                type: "select",
                key: "service_tier",
                label: "Speed",
                defaultValue: "default",
                choices: [
                  { value: "default", label: "Normal" },
                  { value: "priority", label: "Fast" },
                  { value: "flex", label: "Flex" },
                ],
              },
              { type: "toggle", key: "plan_mode", label: "Plan" },
            ]
          : [{ type: "toggle", key: "fast_mode", label: "Fast" }],
      options: {},
      error: null,
    }),
    getLarkChannelStatus: async () => ({
      status: {
        bots: state.bots
          ? [
              {
                id: "bot",
                name: "结算助手机器人",
                enabled: true,
                target: { modelScenarioId: "scene" },
              },
            ]
          : [],
      },
      error: null,
    }),
    listLarkCommands: async () => ({
      configs: state.references
        ? [
            {
              id: "report",
              name: "日报任务",
              enabled: false,
              target: { modelScenarioId: "scene" },
            },
            ...(state.secondCommand
              ? [
                  {
                    id: "direct-ai",
                    name: "直接发送ai指令",
                    enabled: true,
                    target: { modelScenarioId: "scene" },
                  },
                ]
              : []),
          ]
        : [],
      error: null,
    }),
    listLarkSubstituteModes: async () => ({ modes: [], error: null }),
    listLarkGroupMessageProcessors: async () => ({ processors: [], error: null }),
    manageLarkUserIdentity: async () => ({ modes: [], error: null }),
    scheduleList: async () => ({ schedules: [], error: null }),
    on: () => () => {},
    observeEvents: () => ({ ready: Promise.resolve(), release: async () => {} }),
  };
  return {
    useHostRuntimeIsConnected: () => true,
    useHostRuntimeClient: () => client,
    getHostRuntimeStore: () => null,
    useHostRuntimeConnectionStatus: () => "connected",
    useHostRuntimeConnectionStatuses: () => ({}),
    useHostRuntimeSnapshot: () => null,
    useHostRuntimeLastError: () => null,
    useHostRuntimeHelloRejection: () => null,
    useHostRuntimeIsDirectoryLoading: () => false,
    useHostRegistryStatus: () => "ready",
    useHostRegistryLoaded: () => true,
    useHostConfirmation: () => null,
    useHostMutations: () => ({}),
    useHostRuntimeAgentDirectoryStatus: () => "ready",
    getHostRuntimeConnectionStatusSince: () => null,
    useHosts: () => [],
  };
});
function Harness() {
  const [route, setRoute] = useState("list");
  const onDone = useCallback(() => setRoute("list"), []);
  state.navigate = setRoute;
  const scenarioId = route === "list" ? undefined : route.split("/").at(-1);
  return (
    <div style={harnessStyle}>
      <ScrollView style={scrollStyle}>
        {route === "list" ? (
          <ModelScenarioList serverId="isolated" />
        ) : (
          <ModelScenarioEditor
            key={route}
            serverId="isolated"
            scenarioId={scenarioId === "new" ? undefined : scenarioId}
            onDone={onDone}
          />
        )}
      </ScrollView>
    </div>
  );
}
function mount(content: React.ReactNode = <Harness />) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SafeAreaProvider>{content}</SafeAreaProvider>
    </QueryClientProvider>,
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1100, 900);
  state.config = { modelScenarios: [] };
  state.references = false;
  state.bots = false;
  state.secondCommand = false;
  state.push.mockReset().mockImplementation((route) => {
    if (typeof route === "string") state.navigate?.(route);
  });
  state.patch.mockReset().mockImplementation(async (patch) => {
    state.config = { ...state.config, ...patch };
    state.listeners.forEach((listener) => listener());
  });
});
afterEach(() => {
  cleanup();
  state.listeners.clear();
  state.navigate = undefined;
  vi.unstubAllGlobals();
});

test.each(["assistant", "team"] as const)(
  "command %s fields replace stored IDs with loaded names and follow renames",
  async (kind) => {
    await page.viewport(1100, 1800);
    const id = "c8cd2b22-3a16-41a5-814e-38ec0f1e966b";
    const cwd = "/Users/bytedance/.paseo/projects/prj_82c47bfc9aa93057";
    const key = `${kind}:${id}`;
    const prefix = kind === "assistant" ? "助手" : "团队";
    const model = openLarkCommandForm({ config: null, botId: "bot", bots: [] });
    model.setField("targetMode", "custom");
    model.setTarget(key, { label: `${prefix} · ${id}` });
    model.setProject(cwd, { label: cwd }, "project");
    model.setProvider("codex", { label: "codex" });
    model.setModel("m1", { label: "m1" });
    function Task() {
      const snapshot = useSyncExternalStore(model.subscribe, model.getState);
      const [version, setVersion] = useState(0);
      const nextVersion = useCallback(() => setVersion(version + 1), [version]);
      const suffix = version === 2 ? "（已改名）" : "";
      const catalog = version
        ? [
            {
              ...entries[1],
              label: `模型供应商${suffix}`,
              models: [{ ...entries[1]!.models![0]!, label: `模型显示名${suffix}` }],
            },
          ]
        : [];
      return (
        <div style={taskStyle}>
          <button type="button" onClick={nextVersion}>
            加载或更新目录
          </button>
          <LarkCommandTargetFields
            serverId="isolated"
            model={model}
            state={snapshot}
            projectOptions={
              version ? [{ id: "project", value: cwd, label: `业务项目${suffix}` }] : []
            }
            targetOptions={
              version ? [{ id: key, value: key, label: `${prefix} · 日报${prefix}${suffix}` }] : []
            }
            entries={catalog}
            supportsDirectorylessProjects
            disabled={false}
          />
        </div>
      );
    }
    mount(<Task />);
    await expect
      .element(page.getByRole("button", { name: `Agent 目标 (${prefix} · ${id})`, exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "加载或更新目录", exact: true }).click();
    await expect
      .element(
        page.getByRole("button", { name: `Agent 目标 (${prefix} · 日报${prefix})`, exact: true }),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "已有项目 (业务项目)", exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("模型供应商 · 模型显示名", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "加载或更新目录", exact: true }).click();
    await expect
      .element(
        page.getByRole("button", {
          name: `Agent 目标 (${prefix} · 日报${prefix}（已改名）)`,
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("模型供应商（已改名） · 模型显示名（已改名）", { exact: true }))
      .toBeVisible();
    expect(model.getState().form).toMatchObject({ cwd, provider: "codex", model: "m1" });
    expect(model.getState().form.target).toMatchObject(
      kind === "assistant" ? { assistantId: id } : { teamId: id },
    );
    if (kind === "assistant")
      await page.screenshot({
        path: "/Users/bytedance/paseo/lark-command-display-names-20261216.png",
        fullPage: true,
      });
  },
);

test.each(["assistant", "team"] as const)(
  "inherited command preview resolves %s and model scenario display names",
  async (kind) => {
    state.config = {
      modelScenarios: [
        {
          id: "scene",
          name: "生产场景",
          provider: "codex",
          model: "m1",
          thinkingOptionId: null,
          models: [{ provider: "codex", model: "m2", priority: 200 }],
        },
      ],
    };
    const bot = {
      id: "bot",
      target: {
        ...(kind === "assistant"
          ? { kind, assistantId: "assistant-id" }
          : { kind, teamId: "team-id" }),
        workspaceId: null,
        cwd: "/project",
        modelScenarioId: "scene",
        provider: "codex",
        model: "m1",
      },
    };
    const model = openLarkCommandForm({ config: null, botId: "bot", bots: [bot] });
    mount(
      <LarkCommandTargetPreview
        serverId="isolated"
        effective={model.getState().effective}
        projectName="业务项目"
      />,
    );
    await expect
      .element(
        page.getByText(kind === "assistant" ? /目标：助手 · 日报助手/ : /目标：团队 · 日报团队/),
      )
      .toBeVisible();
    await expect.element(page.getByText(/Provider：Codex · 模型：模型二/)).toBeVisible();
    await state.patch({
      modelScenarios: [
        {
          ...state.config.modelScenarios[0],
          models: [{ provider: "codex", model: "m1", priority: 300 }],
        },
      ],
    });
    await expect.element(page.getByText(/Provider：Codex · 模型：模型一/)).toBeVisible();
    expect(model.getState().form.targetMode).toBe("inherit");
  },
);

test("saves a same-provider model priority array, edits priorities and removes a candidate", async () => {
  await page.viewport(1100, 1800);
  state.config = {
    modelScenarios: [
      { id: "scene", name: "优先级任务", provider: "claude", model: "m1", thinkingOptionId: null },
    ],
  };
  mount();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByTestId("model-candidates-enable").click();
  // 统一 Provider 锁定为场景主 Provider，新增候选自动继承。
  await expect
    .element(page.getByRole("button", { name: /统一 Provider \(Claude Code\)/ }))
    .toBeVisible();
  await page.getByTestId("model-candidates-add").click();
  await expect
    .element(page.getByRole("button", { name: "候选 2 Provider (Claude Code)" }))
    .toBeDisabled();
  await page.getByRole("button", { name: "候选 2 模型 (选择模型)", exact: true }).click();
  await page.getByRole("button", { name: "模型二", exact: true }).click();
  await page.getByTestId("model-candidate-priority-1").fill("200");
  await page.getByTestId("model-scenario-save").click();
  expect(state.config.modelScenarios[0]).toMatchObject({
    provider: "claude",
    model: "m2",
    models: [
      { provider: "claude", model: "m1", priority: 100 },
      { provider: "claude", model: "m2", priority: 200 },
    ],
  });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect.element(page.getByTestId("model-candidate-priority-1")).toHaveValue("200");
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-priority-editor-20261216.png",
    fullPage: true,
  });
  await page.getByTestId("model-candidate-remove-1").click();
  await page.getByTestId("model-scenario-save").click();
  expect(state.config.modelScenarios[0]).toMatchObject({
    provider: "claude",
    model: "m1",
    models: [{ provider: "claude", model: "m1", priority: 100 }],
  });
});

test("converges a legacy mixed-provider candidate list to the primary provider", async () => {
  await page.viewport(1100, 1800);
  state.config = {
    modelScenarios: [
      {
        id: "legacy-scene",
        name: "存量跨厂场景",
        provider: "claude",
        model: "m1",
        thinkingOptionId: null,
        models: [
          { provider: "claude", model: "m1", priority: 200 },
          { provider: "codex", model: "m2", priority: 100 },
        ],
      },
    ],
  };
  mount();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect.element(page.getByTestId("model-candidates-provider-conflict")).toBeVisible();
  await expect.element(page.getByText(/必须属于同一 Provider/)).toBeVisible();
  await page.getByTestId("model-candidates-converge").click();
  await expect
    .element(page.getByTestId("model-candidates-provider-conflict"))
    .not.toBeInTheDocument();
  await page.getByTestId("model-scenario-save").click();
  expect(state.config.modelScenarios[0]).toMatchObject({
    provider: "claude",
    model: "m1",
    models: [{ provider: "claude", model: "m1", priority: 200 }],
  });
});

test("each model entry independently selects a scene or custom model parameters", async () => {
  await page.viewport(1100, 1800);
  state.config = {
    modelScenarios: [
      {
        id: "scene",
        name: "生产场景",
        provider: "claude",
        model: "m2",
        thinkingOptionId: "high",
        speed: "priority",
        planMode: true,
      },
    ],
  };
  const model = openLarkCommandForm({ config: null, botId: "bot", bots: [] });
  model.setField("targetMode", "custom");
  model.setField("name", "日报");
  model.setField("command", "report");
  model.setField("cwd", "/repo");
  model.setField("models", [
    { provider: "claude", model: "m1", priority: 100 },
    { provider: "claude", model: "m1", priority: 10 },
  ]);
  function Task() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getState);
    return (
      <div style={taskStyle}>
        <LarkCommandTargetFields
          serverId="isolated"
          model={model}
          state={snapshot}
          projectOptions={[]}
          targetOptions={[]}
          entries={entries}
          supportsDirectorylessProjects
          disabled={false}
        />
      </div>
    );
  }
  mount(<Task />);
  await page.getByTestId("model-config-edit-1").click();
  await page.getByTestId("model-config-scenario").click();
  await page.getByRole("button", { name: "生产场景", exact: true }).click();
  await expect.element(page.getByTestId("model-config-scenario-summary")).toBeVisible();
  await page.getByTestId("model-config-save").click();
  await expect.element(page.getByText("模型场景：生产场景", { exact: true })).toBeVisible();
  expect(buildLarkCommandInput(model.getState().form, "project").target.models).toMatchObject([
    {
      provider: "claude",
      model: "m1",
      priority: 100,
    },
    { provider: "claude", model: "m2", modelScenarioId: "scene", priority: 10 },
  ]);
  await page.getByTestId("model-config-edit-0").click();
  await page.getByTestId("model-config-thinking").click();
  await page.getByRole("button", { name: "中", exact: true }).click();
  await page.getByTestId("model-config-speed").click();
  await page.getByRole("button", { name: "普通", exact: true }).click();
  await page.getByTestId("model-config-save").click();
  expect(buildLarkCommandInput(model.getState().form, "project").target.models).toMatchObject([
    {
      provider: "claude",
      model: "m1",
      priority: 100,
      thinkingOptionId: "medium",
      speed: "default",
    },
    { provider: "claude", model: "m2", modelScenarioId: "scene", priority: 10 },
  ]);
  await state.patch({
    modelScenarios: [{ ...state.config.modelScenarios[0]!, name: "生产场景（更新）", model: "m1" }],
  });
  await expect.element(page.getByText("模型场景：生产场景（更新）", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText(/场景模型：Claude Code · 模型一（100）/, { exact: true }))
    .toBeVisible();
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-config-box-scenes-20261218.png",
    fullPage: true,
  });
  await page.getByTestId("model-config-edit-1").click();
  await page.getByTestId("model-config-scenario").click();
  await page.getByRole("button", { name: "自定义模型", exact: true }).click();
  await page.getByTestId("model-config-provider").click();
  await page.getByRole("button", { name: "Claude Code", exact: true }).click();
  await page.getByTestId("model-config-model").click();
  await page.getByRole("button", { name: "模型二", exact: true }).click();
  await page.getByTestId("model-config-save").click();
  expect(model.getState().form.models?.[1]).toMatchObject({
    provider: "claude",
    model: "m2",
    priority: 10,
  });
  expect(model.getState().form.models?.[1]?.modelScenarioId).toBeUndefined();
  expect(model.getState().form.models?.[0]).toMatchObject({
    thinkingOptionId: "medium",
    speed: "default",
  });
});

test("command preview resolves a candidate scene instead of its stored model snapshot", async () => {
  state.config = {
    modelScenarios: [
      { id: "scene", name: "生产场景", provider: "codex", model: "m2", thinkingOptionId: null },
    ],
  };
  const bot = {
    id: "bot",
    target: {
      kind: "workspace" as const,
      cwd: "/repo",
      workspaceId: null,
      provider: "codex",
      model: "stale",
      models: [{ provider: "codex", model: "stale", priority: 100, modelScenarioId: "scene" }],
    },
  };
  const model = openLarkCommandForm({ config: null, botId: "bot", bots: [bot] });
  mount(<LarkCommandTargetPreview serverId="isolated" effective={model.getState().effective} />);
  await expect.element(page.getByText(/Provider：Codex · 模型：模型二/)).toBeVisible();
  await state.patch({ modelScenarios: [{ ...state.config.modelScenarios[0]!, model: "m1" }] });
  await expect.element(page.getByText(/Provider：Codex · 模型：模型一/)).toBeVisible();
});

test("creates and edits on secondary pages, then deletes an unreferenced scenario", async () => {
  mount();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await expect.element(page.getByTestId("model-scenario-editor")).toBeVisible();
  await page.getByTestId("model-scenario-name").fill("通用任务");
  await page.getByRole("button", { name: "Provider (选择提供方)", exact: true }).click();
  await page.getByRole("button", { name: "Claude Code", exact: true }).click();
  await page.getByRole("button", { name: "模型 (选择模型)", exact: true }).click();
  await page.getByRole("button", { name: "模型一", exact: true }).click();
  await page.getByTestId("model-scenario-save").click();
  await expect.element(page.getByText("通用任务", { exact: true })).toBeVisible();
  expect(state.config.modelScenarios[0]).toMatchObject({
    name: "通用任务",
    provider: "claude",
    model: "m1",
    thinkingOptionId: null,
  });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("button", { name: "模型 (模型一)", exact: true }).click();
  await page.getByRole("button", { name: "模型二", exact: true }).click();
  await page.getByTestId("model-scenario-save").click();
  await expect.element(page.getByText(/claude · m2/)).toBeVisible();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect.element(page.getByText("暂无模型场景", { exact: true })).toBeVisible();
  expect(state.config.modelScenarios).toEqual([]);
});

test("shows disabled associated tasks, blocks deletion and navigates to the task", async () => {
  state.references = true;
  state.config = {
    modelScenarios: [
      {
        id: "scene",
        name: "生产任务",
        provider: "claude",
        model: "m1",
        thinkingOptionId: "medium",
      },
    ],
  };
  mount();
  await expect.element(page.getByText(/1 个关联任务/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "删除", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect.element(page.getByText("日报任务", { exact: true })).toBeVisible();
  await expect.element(page.getByText("指令任务 · 已停用", { exact: true })).toBeVisible();
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-scenario-associated-tasks-20261216.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  expect(state.push).toHaveBeenLastCalledWith(
    expect.objectContaining({
      params: {
        serverId: "isolated",
        scenarioReferenceKind: "command",
        scenarioReferenceId: "report",
      },
    }),
  );
});

test("association counts include bots so the badge matches every listed row", async () => {
  state.references = true;
  state.bots = true;
  state.secondCommand = true;
  state.config = {
    modelScenarios: [
      {
        id: "scene",
        name: "生产任务",
        provider: "claude",
        model: "m1",
        thinkingOptionId: "medium",
      },
    ],
  };
  mount();
  await expect.element(page.getByText(/3 个关联任务/)).toBeVisible();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect.element(page.getByText("关联任务（3）", { exact: true })).toBeVisible();
  await expect.element(page.getByText("结算助手机器人", { exact: true })).toBeVisible();
  await expect.element(page.getByText("机器人 · 已启用", { exact: true })).toBeVisible();
  await expect.element(page.getByText("日报任务", { exact: true })).toBeVisible();
  await expect.element(page.getByText("直接发送ai指令", { exact: true })).toBeVisible();
});

test("task scene locks provider/model, allows intelligence override and reflects live changes", async () => {
  await page.viewport(1100, 1800);
  state.config = {
    modelScenarios: [
      {
        id: "scene",
        name: "生产任务",
        provider: "codex",
        model: "m1",
        thinkingOptionId: "medium",
        speed: "priority",
        planMode: true,
        models: [
          { provider: "codex", model: "m1", priority: 100 },
          { provider: "codex", model: "m2", priority: 10 },
        ],
      },
    ],
  };
  const model = openLarkCommandForm({ config: null, botId: "bot", bots: [] });
  model.setField("targetMode", "custom");
  model.setField("name", "日报");
  model.setField("command", "report");
  model.setField("cwd", "/repo");
  function Task() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getState);
    return (
      <div style={taskStyle}>
        <LarkCommandTargetFields
          serverId="isolated"
          model={model}
          state={snapshot}
          projectOptions={[]}
          targetOptions={[]}
          entries={entries}
          supportsDirectorylessProjects
          disabled={false}
        />
      </div>
    );
  }
  mount(<Task />);
  await page.getByTestId("model-config-add").click();
  await page.getByTestId("model-config-scenario").click();
  await page.getByRole("button", { name: "生产任务", exact: true }).click();
  await expect.element(page.getByTestId("model-config-scenario-summary")).toBeVisible();
  expect(screen.queryByTestId("model-config-provider")).toBeNull();
  expect(screen.queryByTestId("model-config-model")).toBeNull();
  await page.getByTestId("model-config-thinking").click();
  await page.getByRole("button", { name: "高", exact: true }).click();
  await page.getByTestId("model-config-speed").click();
  await page.getByRole("button", { name: "普通", exact: true }).click();
  await page.getByTestId("model-config-plan").click();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByTestId("model-config-save").click();
  expect(buildLarkCommandInput(model.getState().form, "project").target).toMatchObject({
    provider: "codex",
    model: "m1",
    modelScenarioId: undefined,
    models: [
      {
        provider: "codex",
        model: "m1",
        modelScenarioId: "scene",
        priority: 100,
        thinkingOptionId: "high",
        speed: "default",
        planMode: false,
      },
    ],
  });
  await state.patch({
    modelScenarios: [
      {
        ...state.config.modelScenarios[0],
        model: "m2",
        models: [{ provider: "codex", model: "m2", priority: 200 }],
      },
    ],
  });
  await expect
    .element(page.getByText(/场景模型：Codex · 模型二（200）/, { exact: true }))
    .toBeVisible();
  await page.getByTestId("model-config-edit-0").click();
  await page.getByTestId("model-config-thinking").click();
  await page.getByRole("button", { name: "继承场景智能等级", exact: true }).click();
  await page.getByTestId("model-config-speed").click();
  await page.getByRole("button", { name: "继承场景", exact: true }).click();
  await page.getByTestId("model-config-plan").click();
  await page.getByRole("button", { name: "继承场景", exact: true }).click();
  await page.getByTestId("model-config-save").click();
  expect(buildLarkCommandInput(model.getState().form, "project").target).toMatchObject({
    provider: "codex",
    model: "m2",
    models: [
      {
        provider: "codex",
        model: "m2",
        modelScenarioId: "scene",
        priority: 100,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
    ],
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("edits scenario speed and plan mode and retains explicit normal and off after reopen", async () => {
  state.config = {
    modelScenarios: [
      {
        id: "scene",
        name: "生产任务",
        provider: "codex",
        model: "m1",
        thinkingOptionId: "medium",
        speed: "priority",
        planMode: true,
      },
    ],
  };
  mount();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "速度 (Fast)", exact: true }))
    .toBeEnabled();
  await page.getByRole("button", { name: "速度 (Fast)", exact: true }).click();
  await page.getByRole("button", { name: "普通", exact: true }).click();
  await page.getByRole("button", { name: "计划模式 (开启)", exact: true }).click();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByTestId("model-scenario-save").click();
  expect(state.config.modelScenarios[0]).toMatchObject({ speed: "default", planMode: false });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "速度 (普通)", exact: true }))
    .toBeEnabled();
  await expect
    .element(page.getByRole("button", { name: "计划模式 (关闭)", exact: true }))
    .toBeEnabled();
  await page.screenshot({
    path: "/Users/bytedance/paseo/model-scenario-parameters-20261216.png",
    fullPage: true,
  });
});
