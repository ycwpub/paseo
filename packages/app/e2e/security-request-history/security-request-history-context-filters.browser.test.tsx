import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SecurityRequestHistoryContextFilters } from "@/screens/settings/security/security-request-history-context-filters";
import { buildSecurityHistoryContextDirectory } from "@/screens/settings/security/security-request-history-context-model";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native-unistyles", async () => {
  const { lightTheme } = await import("@/styles/theme");
  return {
    StyleSheet: {
      create: (styles: unknown) => (typeof styles === "function" ? styles(lightTheme) : styles),
    },
    useUnistyles: () => ({ theme: lightTheme, rt: { breakpoint: "md" } }),
    withUnistyles: (component: unknown) => component,
    UnistylesRuntime: { themeName: "light", setTheme: () => {} },
  };
});

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("allows querying an unknown Project ID and displays the selected ID", async () => {
  const onProjectChange = vi.fn();
  const onWorkspaceChange = vi.fn();
  const props = {
    directory: buildSecurityHistoryContextDirectory([], "host"),
    scope: "global" as const,
    projectId: "",
    workspaceId: "",
    onProjectChange,
    onWorkspaceChange,
  };
  const { rerender } = render(<SecurityRequestHistoryContextFilters {...props} />);
  await page.getByRole("button", { name: "筛选 Project", exact: true }).click();
  await page.getByPlaceholder("Project 名称或 ID").fill("removed-project");
  await page.getByRole("button", { name: '使用 ID "removed-project"', exact: true }).click();
  expect(onProjectChange).toHaveBeenCalledWith("removed-project");
  expect(onWorkspaceChange).not.toHaveBeenCalled();
  rerender(<SecurityRequestHistoryContextFilters {...props} projectId="removed-project" />);
  expect(screen.getByRole("button", { name: "筛选 Project" }).textContent).toContain(
    "removed-project",
  );
  await page.getByRole("button", { name: "筛选 Project", exact: true }).click();
  await page.getByRole("button", { name: "全部 Project", exact: true }).click();
  expect(onProjectChange).toHaveBeenLastCalledWith("");
});
