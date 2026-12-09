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
import type { PaseoConfigRaw } from "@getpaseo/protocol/messages";

type ReadResult =
  | { ok: true; config: PaseoConfigRaw | null }
  | { ok: false; error: { code: string } };
const runtime = vi.hoisted(() => ({
  supported: true,
  read: vi.fn<(...args: unknown[]) => Promise<ReadResult>>(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ readProjectConfig: runtime.read }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => runtime.supported,
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient;
let archive: ReturnType<typeof useProjectAutoArchive>;

function Harness({ creatingProject = false }: { creatingProject?: boolean }) {
  const [projectId, setProjectId] = useState("a");
  const bindB = useCallback(() => setProjectId("b"), []);
  archive = useProjectAutoArchive({
    serverId: "host",
    cwd: `/${projectId}`,
    projectId,
    creatingProject,
    initialEnabled: true,
  });
  return (
    <>
      <button type="button" onClick={bindB}>
        Bind B
      </button>
      <AutoArchiveFields
        value={archive.value}
        onChange={archive.onChange}
        loading={archive.loading}
        loadError={archive.loadError}
        onRetry={archive.retry}
      />
      <button type="button" disabled={archive.blocked}>
        Save
      </button>
    </>
  );
}

function mount(creatingProject = false) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <Harness creatingProject={creatingProject} />
      </QueryClientProvider>,
    ),
  );
}
const days = () => page.getByRole("textbox", { name: "归档天数", exact: true });
const checkbox = () => page.getByRole("checkbox", { name: "自动归档", exact: true });
function response(enabled: boolean, archiveDays: number): ReadResult {
  return { ok: true, config: { project: { autoArchive: { enabled, days: archiveDays } } } };
}
function deferred() {
  let resolve!: (result: ReadResult) => void;
  const promise = new Promise<ReadResult>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  client?.clear();
  root = null;
  container = null;
  runtime.supported = true;
  runtime.read.mockReset();
});

test("a late Project response cannot overwrite an explicitly edited draft", async () => {
  const pending = deferred();
  runtime.read.mockReturnValue(pending.promise);
  mount();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await days().fill("0");
  await checkbox().click();
  pending.resolve(response(false, 7));
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect.element(days()).toHaveValue("0");
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "true");
  expect(archive.dirty).toBe(true);
});

test("a late response for A stays out of the newly bound B editor", async () => {
  const pending = deferred();
  runtime.read.mockImplementation(async (_cwd, _revision, projectId) =>
    projectId === "a" ? pending.promise : response(true, 3),
  );
  mount();
  await page.getByRole("button", { name: "Bind B" }).click();
  await expect.element(days()).toHaveValue("3");
  pending.resolve(response(false, 9));
  await expect
    .poll(() => client.getQueryData(["project-config", "host", "a"]))
    .toEqual(response(false, 9));
  await expect.element(days()).toHaveValue("3");
  expect(archive.dirty).toBe(false);
});

test("clean drafts refresh from Project cache but dirty drafts keep user edits", async () => {
  runtime.read.mockResolvedValue(response(true, 7));
  mount();
  await expect.element(days()).toHaveValue("7");
  client.setQueryData(["project-config", "host", "a"], response(false, 3));
  await expect.element(days()).toHaveValue("3");
  await days().fill("0");
  client.setQueryData(["project-config", "host", "a"], response(true, 9));
  await expect.element(days()).toHaveValue("0");
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "false");
});

test("read failure blocks save, displays the code and retries", async () => {
  runtime.read
    .mockResolvedValueOnce({ ok: false, error: { code: "project_not_found" } })
    .mockResolvedValue(response(true, 7));
  mount();
  await expect
    .element(page.getByText("无法读取 Project 配置（project_not_found）", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByRole("button", { name: "重新读取归档配置" }).click();
  await expect.element(days()).toHaveValue("7");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("null Project config uses disabled and one day", async () => {
  runtime.read.mockResolvedValue({ ok: true, config: null });
  mount();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "false");
  await expect.element(days()).toHaveValue("1");
});

test("new Project reads explicit defaults but never replaces dirty archive settings", async () => {
  runtime.read.mockResolvedValue(response(false, 7));
  mount(true);
  expect(runtime.read).not.toHaveBeenCalled();
  await expect.element(checkbox()).toHaveAttribute("aria-checked", "true");
  expect(await archive.readCreatedProject({ cwd: "/new", projectId: "new" })).toEqual({
    enabled: false,
    days: "7",
  });
  await days().fill("0");
  expect(await archive.readCreatedProject({ cwd: "/new", projectId: "new" })).toEqual({
    enabled: true,
    days: "0",
  });
});

test("unsupported hosts do not fetch archive config or block legacy saves", async () => {
  runtime.supported = false;
  mount();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(archive.supported).toBe(false);
  expect(runtime.read).not.toHaveBeenCalled();
});

test("invalidates Project config aliases and both channel caches on the same host", async () => {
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
