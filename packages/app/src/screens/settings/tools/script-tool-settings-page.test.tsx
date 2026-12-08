/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScriptCliToolDefinition } from "@getpaseo/protocol/tools/custom-script-tools";
import { ScriptToolSettingsPage } from "./script-tool-settings-page";
import { useToolCatalog } from "./use-tool-catalog";
import { toolCatalogQueryKey } from "./tool-catalog-model";

const runtime = vi.hoisted(() => ({
  focused: true,
  listCliTools: vi.fn(),
  inspectCliTool: vi.fn(),
  saveCliTool: vi.fn(),
  deleteCliTool: vi.fn(),
  runCliTool: vi.fn(),
}));
const navigation = vi.hoisted(() => ({ isFocused: () => runtime.focused }));
vi.mock("expo-router", () => ({ useNavigation: () => navigation }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));

const tool = {
  id: "summary",
  name: "Before",
  description: "Summary",
  type: "python" as const,
  code: "print('{}')",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object" },
};
function catalog(saved: ScriptCliToolDefinition | null) {
  return {
    tools: saved
      ? [
          {
            ...saved,
            name: saved.name ?? saved.id,
            source: "custom" as const,
            command: `paseo tool ${saved.id}`,
            usage: `paseo tool ${saved.id}`,
            requirements: [],
          },
        ]
      : [],
    error: null,
    configError: null,
    configPath: "/host-a/tools.json",
  };
}
function CatalogObserver() {
  const query = useToolCatalog("host-a");
  return (
    <span data-testid="observed-catalog">{query.tools.map((item) => item.name).join(",")}</span>
  );
}
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(toolCatalogQueryKey("host-b"), catalog(tool));
  const onDone = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <CatalogObserver />
      <ScriptToolSettingsPage serverId="host-a" toolId="summary" onDone={onDone} />
    </QueryClientProvider>,
  );
  return { client, onDone, view };
}
beforeEach(() => {
  runtime.focused = true;
  runtime.listCliTools.mockReset().mockResolvedValue(catalog(tool));
  runtime.inspectCliTool.mockReset().mockResolvedValue({ tool, version: "v1", error: null });
  runtime.saveCliTool.mockReset().mockResolvedValue({ tool, version: "v2", error: null });
  runtime.deleteCliTool.mockReset().mockResolvedValue({ id: tool.id, error: null });
});
afterEach(cleanup);

it.each(["blur", "switch-host"] as const)(
  "refreshes the original Host without returning after %s",
  async (change) => {
    const { client, onDone, view } = setup();
    await screen.findByTestId("script-tool-code");
    await waitFor(() => expect(screen.getByTestId("observed-catalog").textContent).toBe("Before"));
    let finishRefresh!: (value: ReturnType<typeof catalog>) => void;
    runtime.listCliTools.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(runtime.listCliTools).toHaveBeenCalledTimes(2));
    if (change === "blur") {
      runtime.focused = false;
    } else {
      view.rerender(
        <QueryClientProvider client={client}>
          <CatalogObserver />
          <ScriptToolSettingsPage serverId="host-b" toolId="summary" onDone={onDone} />
        </QueryClientProvider>,
      );
    }
    await act(async () => finishRefresh(catalog({ ...tool, name: "After" })));
    await waitFor(() => expect(screen.getByTestId("observed-catalog").textContent).toBe("After"));
    expect(onDone).not.toHaveBeenCalled();
    expect(client.getQueryState(toolCatalogQueryKey("host-b"))?.isInvalidated).toBe(false);
  },
);

it.each(["save", "delete"] as const)(
  "refreshes a late successful %s after the editor unmounts without navigating",
  async (operation) => {
    const { client, onDone, view } = setup();
    await screen.findByTestId("script-tool-code");
    await waitFor(() => expect(screen.getByTestId("observed-catalog").textContent).toBe("Before"));
    let finish!: () => void;
    if (operation === "save") {
      runtime.saveCliTool.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({ tool: { ...tool, name: "After" }, version: "v2", error: null });
          }),
      );
    } else {
      runtime.deleteCliTool.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ id: tool.id, error: null });
          }),
      );
    }
    fireEvent.click(
      screen.getByRole("button", { name: operation === "save" ? "Save" : "Delete tool" }),
    );
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    view.rerender(
      <QueryClientProvider client={client}>
        <CatalogObserver />
      </QueryClientProvider>,
    );
    runtime.listCliTools.mockResolvedValue(
      catalog(operation === "save" ? { ...tool, name: "After" } : null),
    );
    await act(async () => finish());
    await waitFor(() =>
      expect(screen.getByTestId("observed-catalog").textContent).toBe(
        operation === "save" ? "After" : "",
      ),
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(client.getQueryState(toolCatalogQueryKey("host-b"))?.isInvalidated).toBe(false);
  },
);
