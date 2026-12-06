// @vitest-environment jsdom
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { OpenProjectResult } from "@/hooks/open-project";
import type { useOpenProject, useCloneGithubProject } from "@/hooks/use-open-project";
import type { useHostRuntimeClient, getHostRuntimeStore } from "@/runtime/host-runtime";
import type { useSessionStore } from "@/stores/session-store";
import type { AddProjectFlowRequest } from "@/stores/add-project-flow-store";
import { addProjectProblem } from "./failure-copy";
import { openAddProjectFlow } from "./model";
import { useAddProjectActions } from "./use-add-project-actions";

type HostClient = NonNullable<ReturnType<typeof useHostRuntimeClient>>;
type SessionStore = ReturnType<typeof useSessionStore.getState>;
interface MockFlowStore {
  rememberLocation: (hostId: string, location: string) => void;
}

const fixtures = vi.hoisted(() => ({
  createFolder: vi.fn<HostClient["createProjectDirectory"]>(),
  createProject: vi.fn<HostClient["createDirectorylessProject"]>(),
  open: vi.fn<ReturnType<typeof useOpenProject>>(),
  clone: vi.fn<ReturnType<typeof useCloneGithubProject>>(),
  pick: vi.fn<() => Promise<string | null>>(),
  acceptProjectSnapshot: vi.fn<ReturnType<typeof getHostRuntimeStore>["acceptProjectSnapshot"]>(),
  rememberLocation: vi.fn<MockFlowStore["rememberLocation"]>(),
  showMobileAgent: vi.fn<() => void>(),
  setHasHydratedWorkspaces: vi.fn<SessionStore["setHasHydratedWorkspaces"]>(),
  onClose: vi.fn<() => void>(),
  clientAvailable: true,
  nextRequestId: 100,
}));
vi.mock("@/desktop/pick-directory", () => ({ pickDirectory: fixtures.pick }));
vi.mock("@/hooks/open-project", () => ({
  getOpenProjectFailureReason: (result: OpenProjectResult) => {
    if (result.ok) return null;
    return result.errorCode === "directory_not_found" ? "directory_not_found" : "open_failed";
  },
  registerProjectDescriptor: vi.fn(),
}));
vi.mock("@/hooks/use-open-project", () => ({
  useOpenProject: () => fixtures.open,
  useCloneGithubProject: () => fixtures.clone,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () =>
    fixtures.clientAvailable
      ? {
          createProjectDirectory: fixtures.createFolder,
          createDirectorylessProject: fixtures.createProject,
        }
      : null,
  getHostRuntimeStore: () => ({ acceptProjectSnapshot: fixtures.acceptProjectSnapshot }),
}));
vi.mock("@/stores/add-project-flow-store", () => ({
  useAddProjectFlowStore: <T,>(select: (value: MockFlowStore) => T) =>
    select({ rememberLocation: fixtures.rememberLocation }),
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: { getState: () => ({ showMobileAgent: fixtures.showMobileAgent }) },
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(select: (value: Pick<SessionStore, "setHasHydratedWorkspaces">) => T) =>
    select({ setHasHydratedWorkspaces: fixtures.setHasHydratedWorkspaces }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.clientAvailable = true;
  fixtures.createFolder.mockResolvedValue({
    requestId: "create-folder-fixture",
    directoryPath: null,
    project: null,
    error: null,
    errorCode: null,
  });
  fixtures.createProject.mockResolvedValue({
    requestId: "create-project-fixture",
    project: null,
    error: null,
  });
  fixtures.open.mockResolvedValue({ ok: false, errorCode: null, error: null });
  fixtures.clone.mockResolvedValue({ ok: false, errorCode: null, error: null });
  fixtures.pick.mockRejectedValue(new Error("picker unavailable"));
});
afterEach(cleanup);

function useActions() {
  const { t } = useTranslation();
  const [state, setState] = useState(() => openAddProjectFlow({ hosts: [] }));
  const [request] = useState<AddProjectFlowRequest>(() => ({ id: fixtures.nextRequestId++ }));
  const actions = useAddProjectActions({
    hostId: "test-host",
    setState,
    onClose: fixtures.onClose,
    request,
  });
  const failure = state.submission.status === "failed" ? state.submission : null;
  return {
    actions,
    failure,
    text: addProjectProblem(state, t),
  };
}

it.each([
  ["open", "无法添加项目", "Unable to add project"],
  ["browse", "无法浏览文件夹", "Unable to browse for a folder"],
  ["clone", "无法克隆项目", "Unable to clone project"],
  ["createFolder", "无法创建文件夹", "Unable to create folder"],
  ["createProject", "无法创建项目", "Unable to create project"],
] as const)("本地 %s 失败兜底随切语言更新", async (kind, chinese, english) => {
  await i18n.changeLanguage("zh-CN");
  const { result } = renderHook(useActions);
  await act(async () => {
    const actions = result.current.actions;
    if (kind === "open") actions.openFolder("/raw/path");
    else if (kind === "browse") actions.browse();
    else if (kind === "clone")
      actions.clone(
        {
          id: "repo",
          nameWithOwner: "owner/repo",
          cloneUrl: "https://example.test/repo.git",
          description: null,
          updatedAt: null,
        },
        "/raw/path",
      );
    else if (kind === "createFolder") actions.createFolder("raw", "/raw/path");
    else actions.createDirectorylessProject("Raw Muse Code");
  });
  expect(result.current.text).toBe(chinese);
  expect(result.current.failure).toHaveProperty("localError", kind);
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  expect(result.current.text).toBe(english);
});

it("本地未找到文件夹提示与原始服务器错误区分", async () => {
  fixtures.open.mockResolvedValue({ ok: false, errorCode: "directory_not_found", error: null });
  await i18n.changeLanguage("zh-CN");
  const { result } = renderHook(useActions);
  await act(async () => {
    result.current.actions.openFolder("/raw/path");
  });
  expect(result.current.text).toBe("未找到文件夹");
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  expect(result.current.text).toBe("Folder not found");
});

it.each(["Unable to create project", "EACCES: /raw/Muse Code"])(
  "服务器原始错误 %s 不因与本地文案相同而被翻译",
  async (error) => {
    fixtures.createProject.mockResolvedValue({
      requestId: "raw-error-fixture",
      project: null,
      error,
    });
    await i18n.changeLanguage("zh-CN");
    const { result } = renderHook(useActions);
    await act(async () => {
      result.current.actions.createDirectorylessProject("raw");
    });
    expect(result.current.text).toBe(error);
    expect(result.current.failure).not.toHaveProperty("localError");
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(result.current.text).toBe(error);
  },
);

it("抛出的原始错误不翻译，无 message 时使用本地兜底", async () => {
  fixtures.createProject.mockRejectedValue(new Error("RAW Error /raw/path"));
  await i18n.changeLanguage("zh-CN");
  const { result } = renderHook(useActions);
  await act(async () => {
    result.current.actions.createDirectorylessProject("raw");
  });
  expect(result.current.text).toBe("RAW Error /raw/path");
  fixtures.createProject.mockRejectedValue({});
  await act(async () => {
    result.current.actions.createDirectorylessProject("raw");
  });
  expect(result.current.text).toBe("无法创建项目");
});

it.each(["createFolder", "createProject"] as const)(
  "无 client 时 %s 使用明确本地错误标识",
  async (kind) => {
    fixtures.clientAvailable = false;
    await i18n.changeLanguage("zh-CN");
    const { result } = renderHook(useActions);
    await act(async () => {
      if (kind === "createFolder") result.current.actions.createFolder("raw", "/raw/path");
      else result.current.actions.createDirectorylessProject("raw");
    });
    expect(result.current.failure).toHaveProperty("localError", kind);
    expect(result.current.text).toBe(kind === "createFolder" ? "无法创建文件夹" : "无法创建项目");
    expect(fixtures.createFolder).not.toHaveBeenCalled();
    expect(fixtures.createProject).not.toHaveBeenCalled();
  },
);
