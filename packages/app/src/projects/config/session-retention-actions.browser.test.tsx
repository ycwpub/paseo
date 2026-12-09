import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import ProjectSettingsScreen from "@/screens/project-settings-screen";
import type { PaseoConfigRaw, ProjectConfigRpcError } from "@getpaseo/protocol/messages";

const runtime = vi.hoisted(() => ({
  onBack: vi.fn(),
  deleteSupported: true,
  policy: { enabled: true, days: 7 } as NonNullable<
    NonNullable<PaseoConfigRaw["project"]>["autoArchive"]
  >,
  read: vi.fn(async () => ({
    ok: true as const,
    config: { project: { directoryMode: "multiple" as const, autoArchive: runtime.policy } },
    revision: null,
  })),
  write: vi.fn(
    async (input: {
      config: PaseoConfigRaw;
    }): Promise<
      | { ok: true; config: PaseoConfigRaw; revision: null }
      | { ok: false; error: ProjectConfigRpcError }
    > => {
      runtime.policy = input.config.project!.autoArchive!;
      return { ok: true, config: input.config, revision: null };
    },
  ),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    readProjectConfig: runtime.read,
    writeProjectConfig: runtime.write,
  }),
  useHostRuntimeSnapshot: () => ({ connectionStatus: "online" }),
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  useHostRuntimeConnectionStatuses: () => new Map([["host", "online"]]),
  useHosts: () => [],
  useHostRegistryStatus: () => "ready",
  useHostRegistryLoaded: () => true,
  useHostConfirmation: () => ({ pending: null, answer: vi.fn() }),
  useHostMutations: () => ({}),
  getHostRuntimeConnectionStatusSince: () => null,
  isHostRuntimeConnected: () => true,
  isHostRuntimeDirectoryLoading: () => false,
  getHostRuntimeStore: () => ({
    getClient: () => null,
    getHosts: () => [],
    acquireDirectoryDemand: () => () => {},
    subscribe: () => () => {},
    subscribeAll: () => () => {},
    getVersion: () => 0,
  }),
}));
vi.mock("@/runtime/host-features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-features")>()),
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "projectAutoDelete" ? runtime.deleteSupported : true,
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: [
      {
        viewKey: "project",
        projectName: "Retention Project",
        hosts: [
          {
            serverId: "host",
            projectId: "project",
            repoRoot: "/repo",
            projectName: "Retention Project",
            projectCustomName: null,
            isOnline: true,
            workspaces: [],
            workspaceCount: 0,
          },
        ],
      },
    ],
  }),
}));
vi.mock("@react-navigation/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-navigation/native")>()),
  useFocusEffect: () => undefined,
}));
vi.mock("@/contexts/toast-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/toast-context")>()),
  useToast: () => ({ show: vi.fn() }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: null, patchConfig: vi.fn() }),
}));
vi.mock("@/projects/icons", () => ({
  useProjectIcons: () => new Map(),
  useProjectIcon: () => null,
  resolveProjectIconLookup: () => null,
  projectIconDataUri: () => null,
}));
vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: () => null,
  projectIconRadius: () => 4,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: () => null,
  FULL_SHEET_SNAP_POINTS: ["92%"],
  SHEET_HORIZONTAL_PADDING_SCALE: 6,
  SheetBackground: () => null,
  SheetHandle: () => null,
  SheetDragArea: () => null,
  SheetBottomInset: () => null,
  SheetHeaderIconButton: () => null,
  SheetHeaderMenuButton: () => null,
  SheetHeaderSubtitle: () => null,
  SheetHeaderView: () => null,
  InlineHeaderView: () => null,
  SheetFooter: () => null,
}));
vi.mock("@/components/project-edit-sheet", () => ({ ProjectEditSheet: () => null }));
vi.mock("@/projects/project-parent-link", () => ({ ProjectParentLink: () => null }));
vi.mock("@/projects/config/project-directory-list-section", () => ({
  ProjectDirectoryListSection: () => null,
}));
vi.mock("@/projects/lark/project-lark-groups-list", () => ({ ProjectLarkGroupsList: () => null }));
vi.mock("@/plugins/project/project-linked-plugin-projects", () => ({
  ProjectLinkedPluginProjects: () => null,
}));
vi.mock("@/screens/settings/memory/project-memory-card", () => ({ ProjectMemoryCard: () => null }));
vi.mock("@/navigation/settings-feature-navigation", () => ({
  openProjectKnowledgeSettings: vi.fn(),
  openProjectSettings: vi.fn(),
  openHostOverview: vi.fn(),
  openProjectLarkGroupsSettings: vi.fn(),
  openProjectLarkGroupSettings: vi.fn(),
  openHostResourceSync: vi.fn(),
  returnFromSettings: vi.fn(),
}));
vi.mock("@/projects/permissions/project-call-permissions-editor", () => ({
  ProjectCallPermissionsEditor: () => null,
}));
vi.mock("@/screens/settings/security/security-request-history-page", () => ({
  SecurityRequestHistoryPage: () => null,
}));
vi.mock("@/screens/settings/security/security-request-types-page", () => ({
  SecurityRequestTypesPage: () => null,
}));
vi.mock("@/screens/settings/security/external-proxy-request-types-page", () => ({
  ExternalProxyRequestTypesPage: () => null,
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let cache: QueryClient | null = null;
let revision = 0;
function mount() {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  cache?.clear();
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  revision += 1;
  flushSync(() =>
    root!.render(
      <QueryClientProvider client={cache!}>
        <I18nextProvider i18n={i18n}>
          <ProjectSettingsScreen
            key={revision}
            serverId="host"
            projectId="project"
            onBackToProjects={runtime.onBack}
            showBackToProjects={false}
          />
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}
const days = () => page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
const archive = () => page.getByRole("checkbox", { name: "自动归档", exact: true });
const deletion = () => page.getByRole("checkbox", { name: "自动删除", exact: true });
const savedPolicy = () => runtime.write.mock.calls.at(-1)?.[0].config.project?.autoArchive;
async function save() {
  const count = runtime.write.mock.calls.length;
  await page.getByTestId("save-button").click();
  await expect.poll(() => runtime.write.mock.calls.length).toBe(count + 1);
}
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  cache?.clear();
  root = null;
  container = null;
  cache = null;
  runtime.deleteSupported = true;
  runtime.policy = { enabled: true, days: 7 };
  vi.clearAllMocks();
});

test("Project saves exclusive delete, reopens and preserves days when disabled or switched", async () => {
  mount();
  await expect.element(days()).toHaveValue("7");
  await deletion().click();
  await expect.element(archive()).toHaveAttribute("aria-checked", "false");
  await days().fill("0");
  await save();
  expect(savedPolicy()).toEqual({ enabled: true, days: 0, action: "delete" });
  mount();
  await expect.element(days()).toHaveValue("0");
  await expect.element(deletion()).toHaveAttribute("aria-checked", "true");
  await page
    .getByTestId("auto-archive-fields")
    .screenshot({ path: "/tmp/session-retention-ui-project.png" });
  await deletion().click();
  await save();
  expect(savedPolicy()).toEqual({ enabled: false, days: 0, action: "delete" });
  await archive().click();
  await save();
  expect(savedPolicy()).toEqual({ enabled: true, days: 0, action: "archive" });
});

test("Project blocks unsupported delete without discarding the draft", async () => {
  runtime.deleteSupported = false;
  runtime.policy = { enabled: true, days: 7, action: "delete" };
  mount();
  await expect.element(days()).toHaveValue("7");
  await expect.element(page.getByTestId("save-button")).toBeDisabled();
  await expect.element(page.getByText(/更新宿主后可使用自动删除/u)).toBeVisible();
  await archive().click();
  await save();
  expect(savedPolicy()).toEqual({ enabled: true, days: 7, action: "archive" });
});

test("Project revision conflict preserves delete draft and blocks repeated writes", async () => {
  runtime.write.mockResolvedValueOnce({
    ok: false,
    error: { code: "stale_project_config", currentRevision: null },
  });
  mount();
  await expect.element(days()).toHaveValue("7");
  await deletion().click();
  await days().fill("0");
  await save();
  await expect.element(page.getByTestId("stale-callout")).toBeVisible();
  await expect.element(page.getByTestId("save-button")).toBeDisabled();
  await expect.element(days()).toHaveValue("0");
  await expect.element(deletion()).toHaveAttribute("aria-checked", "true");
  expect(runtime.write).toHaveBeenCalledTimes(1);
});
