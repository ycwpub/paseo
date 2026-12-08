import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings";
import { APP_SETTINGS_QUERY_KEY } from "@/hooks/use-settings/storage";
import { i18n } from "@/i18n/i18next";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav/model";
import {
  UsageSidebarItem,
  UsageSidebarRoot,
  useOpenSidebarUsage,
  useUsageSummary,
} from "./sidebar-item";
import type { PinnedUsageSource } from "./pinned";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

function UsageEntries({ sources }: { sources?: readonly PinnedUsageSource[] }) {
  const summary = useUsageSummary();
  const open = useOpenSidebarUsage();
  return (
    <>
      <UsageSidebarItem sources={sources ?? summary} />
      <button type="button" data-testid="sidebar-usage-icon" onClick={open}>
        Usage
      </button>
    </>
  );
}

it("opens the real usage modal without reports", async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSidebarRoot>
          <UsageEntries />
        </UsageSidebarRoot>
      </QueryClientProvider>,
    );
  });

  const icon = container.querySelector<HTMLElement>('[data-testid="sidebar-usage-icon"]');
  expect(icon).not.toBeNull();
  expect(container.querySelector('[data-testid="sidebar-usage"]')).toBeNull();
  await act(async () => icon!.click());
  await expect
    .poll(() => document.querySelector('[data-testid="usage-modal-title"]')?.textContent)
    .toBe(i18n.t(builtinSidebarNavLabelKey("usage")));
  expect(document.querySelector('[data-testid="usage-modal-body"]')?.textContent).toContain(
    i18n.t("providerUsage.noHosts"),
  );
});

it("opens the same usage modal from a data-bearing summary", async () => {
  const sources: PinnedUsageSource[] = [
    {
      key: "claude/account",
      icon: null,
      hasError: false,
      windows: [
        {
          key: "claude/account/session",
          label: "Claude Session 20% used",
          shortLabel: "5h",
          compactLabel: "5h",
          percent: 20,
          percentText: "20%",
          tone: "ok",
        },
      ],
    },
  ];
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSidebarRoot>
          <UsageEntries sources={sources} />
        </UsageSidebarRoot>
      </QueryClientProvider>,
    );
  });
  const summary = container.querySelector<HTMLElement>('[data-testid="sidebar-usage"]');
  expect(summary?.textContent).toContain("20%");
  expect(summary?.getAttribute("aria-label")).toContain("Claude Session 20% used");
  await act(async () => summary!.click());
  await expect
    .poll(() => document.querySelector('[data-testid="usage-modal-title"]')?.textContent)
    .toBe(i18n.t(builtinSidebarNavLabelKey("usage")));
});
