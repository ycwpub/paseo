// @vitest-environment jsdom
import { useCallback, type MouseEvent, type ChangeEvent, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { en, zhCN } from "@/i18n/resources/resolved-resources";
import type { AdaptiveModalSheetProps } from "@/components/adaptive-modal-sheet";
import type { ComboboxProps } from "@/components/ui/combobox";
import type { FieldProps, FormTextInputProps } from "@/components/ui/form-field";
import type { SegmentedControlOption } from "@/components/ui/segmented-control";
import type { HostPickerProps } from "@/components/hosts/host-picker";
import type { FieldTriggerProps } from "@/screens/new-workspace/form/field-trigger";
import type { AddProjectFlowRequest } from "@/stores/add-project-flow-store";
import type { AddProjectActions } from "./use-add-project-actions";
import type { AddProjectHost, AddProjectTab, GithubRepositoryChoice } from "./model";
import type { ResultListNotice, ResultRow } from "./result-list";
import type { SearchResult } from "./searches";
import { AddProjectFlow } from "./index";

interface MockButtonProps {
  children: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  testID?: string;
}

interface MockSegmentedControlProps {
  options: SegmentedControlOption<AddProjectTab>[];
  onValueChange: (value: AddProjectTab) => void;
}

function MockSegmentedControl({ options, onValueChange }: MockSegmentedControlProps) {
  const selectOption = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLButtonElement) || target.disabled) return;
      const option = options.find((item) => item.value === target.value);
      if (option) onValueChange(option.value);
    },
    [onValueChange, options],
  );
  return (
    <div onClick={selectOption}>
      {options.map((option) => (
        <button key={option.value} type="button" value={option.value} disabled={option.disabled}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

function MockFormTextInput({
  initialValue,
  onChangeText,
  placeholder,
  accessibilityLabel,
}: Pick<
  FormTextInputProps,
  "initialValue" | "onChangeText" | "placeholder" | "accessibilityLabel"
>) {
  const changeText = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChangeText?.(event.target.value),
    [onChangeText],
  );
  return (
    <input
      defaultValue={initialValue}
      onChange={changeText}
      placeholder={placeholder}
      aria-label={accessibilityLabel}
    />
  );
}

interface MockFlowStore {
  lastLocationByHost: Record<string, string>;
}

interface MockResultListProps {
  rows: ResultRow[];
  notice: ResultListNotice | null;
}

interface TranslationTree {
  [key: string]: string | TranslationTree;
}

function checkTranslations(source: TranslationTree, translated: TranslationTree) {
  expect(Object.keys(translated).sort()).toEqual(Object.keys(source).sort());
  for (const [key, value] of Object.entries(source)) {
    const candidate = translated[key];
    if (typeof value === "string") {
      expect(candidate).toMatch(/[\u4e00-\u9fff]/);
      if (typeof candidate !== "string") throw new Error(`Expected string at ${key}`);
      expect([...candidate.matchAll(/{{(.*?)}}/g)].map((match) => match[1]).sort()).toEqual(
        [...value.matchAll(/{{(.*?)}}/g)].map((match) => match[1]).sort(),
      );
    } else {
      if (!candidate || typeof candidate !== "object") throw new Error(`Expected tree at ${key}`);
      checkTranslations(value, candidate);
    }
  }
}

const REQUESTS = {
  directoryless: { id: 1, initialDirectorylessProjectName: "ROUND2 Muse Code" },
  existing: { id: 2 },
  newFolder: { id: 3 },
  clone: { id: 4 },
  offline: { id: 5 },
  noHosts: { id: 6 },
  searchError: { id: 7 },
  rawRepository: { id: 8 },
} satisfies Record<string, AddProjectFlowRequest>;

const fixtures = vi.hoisted(() => ({
  hosts: [
    {
      serverId: "host-1",
      label: "Muse Code Host",
      online: true,
      canAddProject: true,
      canBrowse: true,
      canCloneGithubRepositories: true,
      canSearchGithubRepositories: true,
      canCreateDirectory: true,
      canCreateDirectorylessProject: true,
    },
    {
      serverId: "host-2",
      label: "Other Host",
      online: true,
      canAddProject: true,
      canBrowse: false,
      canCloneGithubRepositories: true,
      canSearchGithubRepositories: true,
      canCreateDirectory: true,
      canCreateDirectorylessProject: true,
    },
  ] as AddProjectHost[],
  search: { items: [], pending: false, error: null } as SearchResult<string>,
  github: { items: [], pending: false, error: null } as SearchResult<GithubRepositoryChoice>,
  createDirectorylessProject: vi.fn<AddProjectActions["createDirectorylessProject"]>(),
  openFolder: vi.fn<AddProjectActions["openFolder"]>(),
  browse: vi.fn<AddProjectActions["browse"]>(),
  clone: vi.fn<AddProjectActions["clone"]>(),
  createFolder: vi.fn<AddProjectActions["createFolder"]>(),
  addHost: vi.fn<() => void>(),
  onClose: vi.fn<() => void>(),
  recommendedPaths: ["/raw/Muse Code/repo"],
  flowStore: { lastLocationByHost: {} } satisfies MockFlowStore,
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    header,
    footer,
    children,
  }: Pick<AdaptiveModalSheetProps, "header" | "footer" | "children">) => (
    <div role="dialog">
      <h1>{header?.title}</h1>
      {header?.actions}
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress, disabled, testID }: MockButtonProps) => (
    <button type="button" onClick={onPress} disabled={disabled} data-testid={testID}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: MockSegmentedControl,
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    label,
    hint,
    error,
    children,
  }: Pick<FieldProps, "label" | "hint" | "error" | "children">) => (
    <div>
      {label}
      {hint}
      {error}
      {children}
    </div>
  ),
  FormTextInput: MockFormTextInput,
}));
vi.mock("@/screens/new-workspace/form/field-trigger", () => ({
  FieldTrigger: ({
    label,
    value,
    accessibilityLabel,
    tooltip,
    onPress,
  }: Pick<FieldTriggerProps, "label" | "value" | "accessibilityLabel" | "tooltip" | "onPress">) => (
    <button type="button" aria-label={accessibilityLabel} title={tooltip} onClick={onPress}>
      {label}: {value}
    </button>
  ),
}));
vi.mock("@/components/hosts/host-picker", () => ({
  HostPicker: ({ title, children, open }: Pick<HostPickerProps, "title" | "children" | "open">) => (
    <div>
      {children}
      {open ? <span>{title}</span> : null}
    </div>
  ),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({
    open,
    title,
    options,
    emptyText,
    searchPlaceholder,
  }: Pick<ComboboxProps, "open" | "title" | "options" | "emptyText" | "searchPlaceholder">) =>
    open ? (
      <div>
        <span>{title}</span>
        <input placeholder={searchPlaceholder} />
        <span>{emptyText}</span>
        {options.map((option) => (
          <span key={option.id}>
            {option.label}
            {option.description}
          </span>
        ))}
      </div>
    ) : null,
}));
vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => <span>⌘1–4</span> }));
vi.mock("@/components/icons/github-icon", () => ({ GitHubIcon: () => null }));
vi.mock("@/hosts/host-status-icon", () => ({ HostStatusIcon: () => null }));
vi.mock("@/hosts/add-host", () => ({ useAddHost: () => fixtures.addHost }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
  getIsElectronRuntimeMac: () => true,
}));
vi.mock("@/keyboard", () => ({ useHardwareKeyboardPresent: () => true }));
vi.mock("@/stores/add-project-flow-store", () => ({
  useAddProjectFlowStore: <T,>(select: (store: MockFlowStore) => T) => select(fixtures.flowStore),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useRecommendedProjectPaths: () => fixtures.recommendedPaths,
}));
vi.mock("./use-add-project-hosts", () => ({ useAddProjectHosts: () => fixtures.hosts }));
vi.mock("./use-add-project-actions", () => ({
  useAddProjectActions: (): AddProjectActions => ({
    openFolder: fixtures.openFolder,
    browse: fixtures.browse,
    clone: fixtures.clone,
    createFolder: fixtures.createFolder,
    createDirectorylessProject: fixtures.createDirectorylessProject,
  }),
}));
vi.mock("./searches", () => ({
  useDirectorySearch: () => fixtures.search,
  useGithubRepositorySearch: () => fixtures.github,
}));
vi.mock("./result-list", () => ({
  ResultList: ({ rows, notice }: MockResultListProps) => (
    <div>
      {rows.map((row) => (
        <span key={row.id}>
          {row.title} {row.subtitle}
        </span>
      ))}
      {notice ? <span>{notice.text}</span> : null}
    </div>
  ),
}));

beforeEach(() => {
  fixtures.hosts.forEach((host) => {
    host.online = true;
    host.canAddProject = true;
    host.canCreateDirectory = true;
    host.canCreateDirectorylessProject = true;
    host.canCloneGithubRepositories = true;
    host.canSearchGithubRepositories = true;
  });
  fixtures.search = { items: [], pending: false, error: null };
  fixtures.github = { items: [], pending: false, error: null };
  fixtures.createDirectorylessProject.mockClear();
});

afterEach(cleanup);

async function language(locale: string) {
  await act(async () => {
    await i18n.changeLanguage(locale);
  });
}

describe("添加项目弹窗固定文案", () => {
  it("首败多目录弹窗及当前草稿随语言切换更新，不需重新打开", async () => {
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.directoryless} onClose={fixtures.onClose} />);
    expect(screen.getByRole("heading").textContent).toBe("添加项目");
    for (const label of ["已有目录", "克隆", "新建文件夹", "多目录", "创建项目"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    const input = screen.getByRole("textbox", { name: "多目录项目名称" }) as HTMLInputElement;
    expect(input.placeholder).toBe("多目录项目名称");
    expect(screen.getByText("名称")).toBeTruthy();
    expect(screen.getByText("切换")).toBeTruthy();
    fireEvent.change(input, { target: { value: "Custom Muse Code" } });
    await language("en");
    expect(screen.getByRole("heading").textContent).toBe("Add project");
    expect(screen.getByRole("textbox", { name: "Multi-directory project name" })).toBe(input);
    expect(input.value).toBe("Custom Muse Code");
    expect(screen.getByRole("button", { name: "Create project" })).toBeTruthy();
    await language("zh-CN");
    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
    expect(fixtures.createDirectorylessProject).toHaveBeenCalledWith("Custom Muse Code");
  });

  it("目录搜索、路径说明、主机和快捷键保留数据并翻译固定文案", async () => {
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.existing} onClose={fixtures.onClose} />);
    expect(screen.getByPlaceholderText("搜索文件夹或输入路径")).toBeTruthy();
    expect(screen.getByRole("button", { name: "浏览" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开项目" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "项目主机" }).textContent).toContain(
      "Muse Code Host",
    );
    expect(screen.getByText("移动")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索文件夹" }), {
      target: { value: "/raw/path" },
    });
    expect(screen.getByText(/打开此路径/).textContent).toContain("/raw/path");
    await language("en");
    expect(screen.getByText(/Open this path/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Project host" }).title).toBe("Host");
  });

  it("新建文件夹校验和打开的位置选择器随切语言刷新", async () => {
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.newFolder} onClose={fixtures.onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));
    const input = screen.getByRole("textbox", { name: "文件夹名称" });
    expect(screen.getByPlaceholderText("我的项目")).toBe(input);
    fireEvent.change(input, { target: { value: "../raw" } });
    expect(screen.getByText(/名称不能包含斜杠/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "项目位置" }));
    expect(screen.getByPlaceholderText("搜索文件夹或输入路径")).toBeTruthy();
    expect(screen.getByText("没有匹配的文件夹")).toBeTruthy();
    await language("en");
    expect(screen.getByText(/Use a name without slashes/)).toBeTruthy();
    expect(screen.getByPlaceholderText("Search folders or enter a path")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Project location" }).textContent).toContain(
      "/raw/Muse Code",
    );
  });

  it("克隆提示和手输仓库说明翻译，URL、协议、owner/repo不翻译", async () => {
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.clone} onClose={fixtures.onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "克隆" }));
    expect(screen.getByPlaceholderText("搜索 GitHub 或粘贴 Git URL")).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "搜索 GitHub" });
    fireEvent.change(input, { target: { value: "owner/repo" } });
    expect(screen.getByText(/通过 HTTPS 克隆 owner\/repo/)).toBeTruthy();
    expect(screen.getByText(/通过 SSH 克隆 owner\/repo/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "克隆项目" })).toBeTruthy();
    await language("en");
    expect(screen.getByText(/Clone owner\/repo via HTTPS/)).toBeTruthy();
    expect(screen.queryByText(/通过 HTTPS 克隆 owner\/repo/)).toBeNull();
    fireEvent.change(input, { target: { value: "https://example.test/owner/repo.git" } });
    expect(screen.getByText(/Clone this repository URL/)).toBeTruthy();
    await language("zh-CN");
    expect(screen.getByText(/克隆此仓库 URL/)).toBeTruthy();
  });

  it("真实仓库描述即使与本地说明相同也不翻译", async () => {
    fixtures.github.items = [
      {
        id: "server-repo-1",
        nameWithOwner: "raw-owner/raw-repo",
        cloneUrl: "https://example.test/raw-owner/raw-repo.git",
        description: "Clone owner/repo via HTTPS",
        updatedAt: null,
      },
    ];
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.rawRepository} onClose={fixtures.onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "克隆" }));
    expect(screen.getByText(/raw-owner\/raw-repo Clone owner\/repo via HTTPS/)).toBeTruthy();
    await language("en");
    expect(screen.getByText(/raw-owner\/raw-repo Clone owner\/repo via HTTPS/)).toBeTruthy();
  });

  it("离线主机提示翻译但主机名称保留", async () => {
    const view = render(<AddProjectFlow request={REQUESTS.offline} onClose={fixtures.onClose} />);
    fixtures.hosts = fixtures.hosts.map((host) => ({ ...host, online: false }));
    view.rerender(<AddProjectFlow request={REQUESTS.offline} onClose={fixtures.onClose} />);
    await language("zh-CN");
    expect(screen.getByTestId("add-project-flow-error").textContent).toBe("Muse Code Host 已离线");
    await language("en");
    expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
      "Muse Code Host is offline",
    );
  });

  it("无主机空态和添加主机按钮翻译", async () => {
    fixtures.hosts = fixtures.hosts.map((host) => ({ ...host, online: false }));
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.noHosts} onClose={fixtures.onClose} />);
    expect(screen.getByText("没有已连接的主机")).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加主机" })).toBeTruthy();
    await language("en");
    expect(screen.getByText("No connected hosts")).toBeTruthy();
  });

  it("原始搜索错误保持不变", async () => {
    fixtures.search.error = "EACCES: /raw/Muse Code";
    await language("zh-CN");
    render(<AddProjectFlow request={REQUESTS.searchError} onClose={fixtures.onClose} />);
    expect(screen.getByText(fixtures.search.error)).toBeTruthy();
    await language("en");
    expect(screen.getByText(fixtures.search.error)).toBeTruthy();
  });

  it("本 flow 的中英键和插值参数完全一致，无英文固定文案回退", () => {
    const english = en.addProjectFlow;
    const chinese = zhCN.addProjectFlow;
    expect(english).toBeTruthy();
    checkTranslations(english, chinese);
  });
});
