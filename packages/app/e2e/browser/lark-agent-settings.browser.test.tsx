import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type {
  LarkChannelBotStatus,
  LarkGroupMessageProcessor,
  LarkSubstituteMode,
} from "@getpaseo/protocol/messages";
import { LarkGroupMessageProcessorEditor } from "@/screens/settings/channels/lark-group-message-processor-editor";
import { LarkSubstituteModeEditor } from "@/screens/settings/channels/lark-substitute-mode-editor";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "@/screens/settings/channels/lark-group-message-processor-form-model";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "@/screens/settings/channels/lark-substitute-mode-form-model";

const runtime = vi.hoisted(() => ({
  create: vi.fn(async (input: unknown) => input),
  update: vi.fn(async (_id: string, input: unknown) => input),
  onSaved: vi.fn(),
}));

const entries: ProviderSnapshotEntry[] = [
  {
    provider: "codex",
    status: "ready",
    enabled: true,
    label: "Codex",
    defaultModeId: "read-only",
    modes: [
      { id: "read-only", label: "只读" },
      { id: "full-access", label: "完全访问" },
    ],
    models: [
      {
        provider: "codex",
        id: "gpt",
        label: "GPT",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "低" },
          { id: "high", label: "高" },
        ],
      },
      {
        provider: "codex",
        id: "gpt-next",
        label: "GPT Next",
        thinkingOptions: [{ id: "medium", label: "中" }],
      },
      { provider: "codex", id: "no-thinking", label: "无思考选项" },
    ],
  },
  {
    provider: "claude",
    status: "ready",
    enabled: true,
    label: "Claude",
    modes: [{ id: "plan", label: "规划" }],
    models: [
      {
        provider: "claude",
        id: "sonnet",
        label: "Sonnet",
        thinkingOptions: [{ id: "normal", label: "普通" }],
      },
    ],
  },
];

vi.mock("@/hooks/use-providers-snapshot", () => ({ useProvidersSnapshot: () => ({ entries }) }));
vi.mock("@/hooks/use-assistants", () => ({ useAssistants: () => ({ assistants: [] }) }));
vi.mock("@/hooks/use-teams", () => ({ useTeams: () => ({ teams: [] }) }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/hooks/open-project", () => ({ registerProjectDescriptor: vi.fn() }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      upsertProject: vi.fn(),
      removeProject: vi.fn(),
      setHasHydratedWorkspaces: vi.fn(),
    }),
}));
vi.mock("@/projects/lark/lark-user-oauth-card", () => ({ LarkUserOAuthCard: () => null }));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@/screens/settings/channels/use-lark-substitute-modes", () => ({
  useLarkSubstituteModes: () => ({
    create: runtime.create,
    update: runtime.update,
    isMutating: false,
  }),
}));
vi.mock("@/screens/settings/channels/use-lark-group-message-processors", () => ({
  useLarkGroupMessageProcessors: () => ({
    create: runtime.create,
    update: runtime.update,
    isMutating: false,
  }),
}));

const bots = [{ id: "bot", name: "测试机器人", appId: "cli_test" }] as LarkChannelBotStatus[];
const timestamp = { id: "entry", createdAt: "2026-12-06", updatedAt: "2026-12-06" };
const groupForm = {
  ...formFromProcessor(null, bots),
  name: "监听",
  provider: "codex",
  model: "gpt",
  cwd: "/repo",
};
const group: LarkGroupMessageProcessor = {
  ...buildProcessorInput({
    form: groupForm,
    ...validateProcessorForm(groupForm, "existing"),
    cwd: "/repo",
    projectId: "project",
  }),
  ...timestamp,
};
const substitute: LarkSubstituteMode = {
  ...buildSubstituteModeInput({
    form: {
      ...createSubstituteModeFormState(null, bots),
      name: "替身",
      provider: "codex",
      model: "gpt",
      cwd: "/repo",
    },
    selectedBot: bots[0],
  }),
  ...timestamp,
  autoArchiveAgent: false,
};

async function resolveDirectory(): Promise<never> {
  throw new Error("This UI test must not access Feishu");
}
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let mountRevision = 0;
function mount(
  kind: "group" | "substitute",
  stored: LarkGroupMessageProcessor | LarkSubstituteMode,
) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  const props = {
    serverId: "host",
    bots,
    directory: { users: [], chats: [] },
    resolveDirectoryUsers: resolveDirectory,
    resolveDirectoryChats: resolveDirectory,
    onSaved: runtime.onSaved,
  };
  mountRevision += 1;
  flushSync(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        {kind === "group" ? (
          <LarkGroupMessageProcessorEditor
            key={mountRevision}
            {...props}
            processor={stored as LarkGroupMessageProcessor}
          />
        ) : (
          <LarkSubstituteModeEditor
            key={mountRevision}
            {...props}
            mode={stored as LarkSubstituteMode}
          />
        )}
      </I18nextProvider>,
    ),
  );
}
function payload() {
  return runtime.update.mock.calls.at(-1)?.[1];
}
async function save() {
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect.poll(() => runtime.onSaved.mock.calls.length).toBeGreaterThan(0);
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
});

test.each(["group", "substitute"] as const)(
  "%s editor selects, saves, reloads and clears Agent settings",
  async (kind) => {
    await page.viewport(1100, 1000);
    mount(kind, kind === "group" ? group : substitute);
    await page.getByRole("button", { name: "权限级别 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "只读", exact: true }).click();
    await page.getByRole("button", { name: "智能等级 (默认)", exact: true }).click();
    await page.getByRole("button", { name: "高", exact: true }).click();
    const archive = page.getByRole("switch", { name: "任务完成后自动归档 Agent", exact: true });
    await archive.click();
    await save();
    expect(payload()).toMatchObject({
      target: { modeId: "read-only", thinkingOptionId: "high" },
      autoArchiveAgent: kind !== "group",
    });

    mount(kind, { ...(kind === "group" ? group : substitute), ...(payload() as object) });
    await expect
      .element(page.getByRole("button", { name: "权限级别 (只读)", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "智能等级 (高)", exact: true }))
      .toBeVisible();
    await expect.element(archive).toHaveAttribute("aria-checked", String(kind !== "group"));
    await page.viewport(1100, 3400);
    await page.screenshot({ path: `/tmp/paseo-lark-agent-settings-${kind}.png`, fullPage: true });
    await page.viewport(1100, 1000);

    await page.getByRole("button", { name: /^模型(?:（可选）)? \(GPT\)$/u }).click();
    await page.getByRole("button", { name: "GPT Next", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "智能等级 (默认)", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "智能等级 (默认)", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "高", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "中", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({
      target: { modeId: "read-only", thinkingOptionId: "medium" },
    });

    await page.getByRole("button", { name: "模型提供方 (Codex)", exact: true }).click();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "权限级别 (默认)", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: /^模型(?:（可选）)? \(选择模型\)$/u }).click();
    await page.getByRole("button", { name: "Sonnet", exact: true }).click();
    await save();
    expect(payload()).toMatchObject({
      target: { provider: "claude", modeId: null, thinkingOptionId: null },
    });
  },
);

test("preserves saved unavailable choices and disables unsupported thinking settings", async () => {
  mount("group", {
    ...group,
    target: {
      ...group.target,
      model: "no-thinking",
      modeId: "legacy",
      thinkingOptionId: "legacy-high",
    },
  });
  await expect
    .element(page.getByRole("button", { name: "权限级别 (legacy)", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "智能等级 (legacy-high)", exact: true }))
    .toBeDisabled();
  await save();
  expect(payload()).toMatchObject({
    target: { modeId: "legacy", thinkingOptionId: "legacy-high" },
  });
  await page.getByRole("button", { name: "权限级别 (legacy)", exact: true }).click();
  await page.getByRole("button", { name: "默认", exact: true }).click();
  await save();
  expect(payload()).toMatchObject({ target: { modeId: null, thinkingOptionId: "legacy-high" } });
});
