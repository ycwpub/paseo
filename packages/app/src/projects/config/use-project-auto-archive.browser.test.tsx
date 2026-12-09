import { useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { AutoArchiveFields } from "./auto-archive-fields";
import {
  invalidateProjectAutoArchiveQueries,
  useProjectAutoArchive,
} from "./use-project-auto-archive";

const runtime = vi.hoisted(() => ({
  supported: true,
  deleteSupported: true,
  read: vi.fn(async () => ({
    ok: true,
    config: { project: { autoArchive: { enabled: false, days: 9, action: "delete" } } },
  })),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ readProjectConfig: runtime.read }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "projectAutoDelete" ? runtime.deleteSupported : runtime.supported,
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient;
let archive: ReturnType<typeof useProjectAutoArchive>;

function Harness({
  initialEnabled = true,
  initialDeleteAgent = false,
  initialDays,
}: {
  initialEnabled?: boolean;
  initialDeleteAgent?: boolean;
  initialDays?: number;
}) {
  const [projectId, setProjectId] = useState("a");
  const [creatingProject, setCreatingProject] = useState(false);
  const bindB = useCallback(() => setProjectId("b"), []);
  const createProject = useCallback(() => setCreatingProject(true), []);
  archive = useProjectAutoArchive({
    serverId: "host",
    initialEnabled,
    initialDeleteAgent,
    initialDays,
  });
  return (
    <>
      <button type="button" onClick={bindB}>
        Bind B
      </button>
      <button type="button" onClick={createProject}>
        New Project
      </button>
      <span>{creatingProject ? "Create" : projectId}</span>
      <AutoArchiveFields
        value={archive.value}
        onChange={archive.onChange}
        supported={archive.fieldsSupported}
        deleteSupported={archive.deleteSupported}
      />
      <button type="button" disabled={archive.blocked}>
        Save
      </button>
    </>
  );
}

function mount(props: Parameters<typeof Harness>[0] = {}) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <Harness {...props} />
      </QueryClientProvider>,
    ),
  );
}
const days = () => page.getByRole("textbox", { name: "归档 / 删除时间（天）", exact: true });
const checkbox = () => page.getByRole("checkbox", { name: "自动归档", exact: true });

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  client?.clear();
  root = null;
  container = null;
  runtime.supported = true;
  runtime.deleteSupported = true;
  runtime.read.mockClear();
});

test("task drafts use their own initial days without reading Project", async () => {
  mount({ initialDays: 3 });
  await expect.element(days()).toHaveValue("3");
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(runtime.read).not.toHaveBeenCalled();
  expect(archive.dirty).toBe(false);
});

test("Project cache changes never replace a clean task draft", async () => {
  mount({ initialEnabled: false, initialDays: 7 });
  client.setQueryData(["project-config", "host", "a"], {
    ok: true,
    config: { project: { autoArchive: { enabled: true, days: 0 } } },
  });
  await expect.element(days()).toHaveValue("7");
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "Bind B" }).click();
  await expect.element(page.getByText("b", { exact: true })).toBeVisible();
  await expect.element(days()).toHaveValue("7");
  expect(archive.dirty).toBe(false);
  expect(runtime.read).not.toHaveBeenCalled();
});

test("changing Project or creation mode retains the edited task draft", async () => {
  mount();
  await days().fill("0");
  await page.getByRole("button", { name: "Bind B" }).click();
  await expect.element(days()).toHaveValue("0");
  expect(archive.dirty).toBe(true);
  await page.getByRole("button", { name: "New Project" }).click();
  await expect.element(days()).toHaveValue("0");
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "true");
  expect(archive.dirty).toBe(true);
  expect(runtime.read).not.toHaveBeenCalled();
});

test("task defaults are one day and turning both actions off retains the days", async () => {
  mount();
  await expect.element(days()).toHaveValue("1");
  await days().fill("3");
  await checkbox().click();
  expect(archive.value).toEqual({ enabled: false, days: "3", action: "archive" });
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("invalid days block save without replacing the draft", async () => {
  mount({ initialDays: 3 });
  for (const invalid of ["-1", "1.5", ""]) {
    await days().fill(invalid);
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect.element(page.getByText("归档 / 删除时间必须是非负整数")).toBeVisible();
    expect(archive.value.days).toBe(invalid);
  }
  await days().fill("0");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("unsupported hosts do not read Project or block unrelated legacy saves", async () => {
  runtime.supported = false;
  mount({ initialDays: 7 });
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(archive.value).toEqual({ enabled: true, days: "7" });
  expect(archive.fieldsSupported).toBe(false);
  expect(runtime.read).not.toHaveBeenCalled();
});

test("task saves invalidate channel caches without invalidating Project policy", async () => {
  mount();
  const taskKeys = [
    ["lark-substitute-modes", "host"],
    ["lark-group-message-processors", "host"],
  ];
  const unchangedKeys = [
    ["project-config", "host", "a"],
    ["projects", "host"],
    ["lark-substitute-modes", "other"],
  ];
  for (const key of [...taskKeys, ...unchangedKeys]) client.setQueryData(key, {});
  await archive.invalidate();
  for (const key of taskKeys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of unchangedKeys) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});

test("Project policy saves still invalidate Project aliases and channel caches", async () => {
  const cache = new QueryClient();
  const keys = [
    ["project-config", "host", "a"],
    ["project-config", "host", "/a"],
    ["projects", "host"],
    ["lark-substitute-modes", "host"],
    ["lark-group-message-processors", "host"],
  ];
  for (const key of [...keys, ["project-config", "other", "a"]]) cache.setQueryData(key, {});
  await invalidateProjectAutoArchiveQueries(cache, "host");
  for (const key of keys) expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
  expect(cache.getQueryState(["project-config", "other", "a"])?.isInvalidated).toBe(false);
  cache.clear();
});

test("exclusive actions share task days and explain deletion scope", async () => {
  mount({ initialDays: 7 });
  const deletion = page.getByRole("checkbox", { name: "自动删除", exact: true });
  await deletion.click();
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "false");
  await expect.element(deletion).toHaveAttribute("aria-checked", "true");
  await expect.element(days()).toHaveValue("7");
  await deletion.click();
  expect(archive.value).toEqual({ enabled: false, days: "7", action: "delete" });
  await checkbox().click();
  expect(archive.value).toEqual({ enabled: true, days: "7", action: "archive" });
  await expect.element(page.getByText(/会话和历史不可恢复/u)).toBeVisible();
  await expect.element(page.getByText(/不删除 Project/u)).toBeVisible();
});

test("old hosts retain initial task delete days and recover on archive selection", async () => {
  runtime.deleteSupported = false;
  mount({ initialEnabled: false, initialDeleteAgent: true, initialDays: 3 });
  await expect.element(days()).toHaveValue("3");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect.element(page.getByText(/更新宿主后可使用自动删除/u)).toBeVisible();
  expect(archive.value).toEqual({ enabled: true, days: "3", action: "delete" });
  await checkbox().click();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect.element(days()).toHaveValue("3");
});

test("a host without retention support honors edits to its initial delete draft", async () => {
  runtime.supported = false;
  runtime.deleteSupported = false;
  mount({ initialEnabled: false, initialDeleteAgent: true, initialDays: 7 });
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  const deletion = page.getByRole("checkbox", { name: "自动删除", exact: true });
  await deletion.click();
  expect(archive.value).toEqual({ enabled: false, action: "delete", days: "7" });
  await days().fill("0");
  await checkbox().click();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(archive.value).toEqual({ enabled: true, action: "archive", days: "0" });
  expect(runtime.read).not.toHaveBeenCalled();
});
