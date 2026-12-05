/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { usePrPaneData } from "@/git/pull-request-panel/use-data";
import { MultiRepositoryPullRequestPanel } from "./multi-repository-pull-request";

vi.mock("@/git/use-project-git-repositories", () => ({
  useProjectGitRepositories: () => ({
    repositories: [{ root: "/repo", label: "repo", pathLabel: "/repo" }],
    isLoading: false,
  }),
}));
vi.mock("@/git/repository-switcher", () => ({ RepositorySwitcher: () => null }));
vi.mock("@/git/pull-request-panel/use-data", () => ({
  usePrPaneData: vi.fn(() => ({
    data: null,
    forge: "github",
    prNumber: null,
    isLoading: false,
    activityLoading: false,
    isRefreshing: false,
    error: null,
    githubFeaturesEnabled: true,
  })),
}));
vi.mock("@/panels/pull-request", async () => {
  const data = await import("./pull-request/data");
  return { ...data, PullRequestContent: () => null };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("suspends status and timeline demand while a repository PR panel is retained but hidden", () => {
  const tree = (active: boolean) => (
    <RetainedPanelActivity active={active}>
      <MultiRepositoryPullRequestPanel serverId="pr-host" workspaceId="pr-workspace" />
    </RetainedPanelActivity>
  );
  const view = render(tree(false));
  expect(vi.mocked(usePrPaneData).mock.lastCall?.[0]).toEqual({
    serverId: "pr-host",
    cwd: "/repo",
    enabled: false,
    timelineEnabled: false,
  });
  view.rerender(tree(true));
  expect(vi.mocked(usePrPaneData).mock.lastCall?.[0]).toEqual({
    serverId: "pr-host",
    cwd: "/repo",
    enabled: true,
    timelineEnabled: true,
  });
});
