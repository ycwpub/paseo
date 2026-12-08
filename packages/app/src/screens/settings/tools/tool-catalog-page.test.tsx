/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliToolDescriptor } from "@getpaseo/protocol/tools/cli-tool-catalog";
import { ToolCatalogPage } from "./tool-catalog-page";
import type { ToolCatalogStatus } from "./tool-catalog-model";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const state = vi.hoisted(() => ({
  status: "ready" as ToolCatalogStatus,
  tools: [] as CliToolDescriptor[],
  configPath: "/host/tools.json" as string | null,
  configError: null as string | null,
  error: null as string | null,
  isRefreshing: false,
  refresh: vi.fn(),
}));
const copy = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("expo-router", () => ({ router: navigation }));
const runtime = vi.hoisted(() => ({
  supported: false,
  connected: true,
  client: {
    inspectCliTool: vi.fn(),
    saveCliTool: vi.fn(),
    deleteCliTool: vi.fn(),
    runCliTool: vi.fn(),
  },
}));

vi.mock("./use-tool-catalog", () => ({ useToolCatalog: () => state }));
vi.mock("expo-clipboard", () => ({ setStringAsync: copy }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => runtime.supported }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));

const tools: CliToolDescriptor[] = [
  {
    id: "sync",
    name: "Update checkout",
    description: "Pull the main branch",
    source: "builtin",
    command: "paseo tool sync",
    usage: "paseo tool sync /repo",
    requirements: ["Git", "Python 3"],
  },
  {
    id: "summary",
    name: "Print summary",
    description: "Summarize the workspace",
    source: "custom",
    command: "paseo tool summary",
    usage: "paseo tool summary -- /repo",
    requirements: [],
  },
];

beforeEach(() => {
  Object.assign(state, {
    status: "ready",
    tools,
    configPath: "/host/tools.json",
    configError: null,
    error: null,
    isRefreshing: false,
  });
  copy.mockReset().mockResolvedValue(undefined);
  state.refresh.mockReset();
  navigation.push.mockReset();
  runtime.supported = false;
  runtime.connected = true;
});
afterEach(cleanup);

describe("ToolCatalogPage", () => {
  it("opens a separate new-tool page on the selected Host", () => {
    runtime.supported = true;
    render(<ToolCatalogPage serverId="host-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Add custom tool" }));
    expect(navigation.push).toHaveBeenCalledWith("/settings/hosts/host-a/tools/new");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("script-tool-code")).toBeNull();
  });

  it("opens script editing on a separate page while leaving legacy tools read-only", () => {
    runtime.supported = true;
    state.tools = [...tools, { ...tools[1], id: "script", name: "Script", type: "python" }];
    render(<ToolCatalogPage serverId="host-a" />);
    expect(screen.queryByRole("button", { name: "Edit Print summary" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Script" }));
    expect(navigation.push).toHaveBeenCalledWith("/settings/hosts/host-a/tools/edit/script");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("disables navigation when disconnected and targets the new Host after switching", () => {
    runtime.supported = true;
    const view = render(<ToolCatalogPage serverId="host-a" />);
    runtime.connected = false;
    view.rerender(<ToolCatalogPage serverId="host-a" />);
    expect(
      screen.getByRole("button", { name: "Add custom tool" }).getAttribute("aria-disabled"),
    ).toBe("true");
    runtime.connected = true;
    view.rerender(<ToolCatalogPage serverId="host-b" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add custom tool" }));
    expect(navigation.push).toHaveBeenCalledWith("/settings/hosts/host-b/tools/new");
  });

  it("hides new actions on old hosts even for script descriptors", () => {
    state.tools = [{ ...tools[1], type: "bash" }];
    render(<ToolCatalogPage serverId="host-a" />);
    expect(screen.queryByRole("button", { name: /^(add|edit|run|delete)/i })).toBeNull();
  });

  it("reports when the clipboard declines a write", async () => {
    copy.mockResolvedValue(false);
    render(<ToolCatalogPage serverId="host-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy command for Update checkout" }));
    await waitFor(() => expect(screen.getByText("Could not copy the command")).toBeTruthy());
    expect(screen.queryByText("Copied")).toBeNull();
  });
  it("shows a refresh error while keeping loaded tools searchable and copyable", () => {
    state.error = "Refresh timed out";
    render(<ToolCatalogPage serverId="host-a" />);
    expect(screen.getByText("Refresh timed out")).toBeTruthy();
    expect(screen.getByText("Update checkout")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy command for Update checkout" })).toBeTruthy();
  });
  it("shows all descriptor details and no run or edit controls", () => {
    render(<ToolCatalogPage serverId="host-a" />);
    for (const tool of tools) {
      expect(screen.getByText(tool.name)).toBeTruthy();
      expect(screen.getByText(tool.description)).toBeTruthy();
      expect(screen.getByText(tool.command)).toBeTruthy();
      expect(screen.getByText(tool.usage)).toBeTruthy();
    }
    expect(screen.getByText("Git · Python 3")).toBeTruthy();
    expect(screen.getByText("None")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(run|edit|delete|add)/i })).toBeNull();
  });

  it("filters by text and source, with an explicit no-match state", () => {
    render(<ToolCatalogPage serverId="host-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(screen.queryByText("Update checkout")).toBeNull();
    expect(screen.getByText("Print summary")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Search names, descriptions, or commands"), {
      target: { value: "checkout" },
    });
    expect(screen.getByText("No tools match your search and source filter.")).toBeTruthy();
  });

  it("copies exactly the advertised command and shows feedback", async () => {
    render(<ToolCatalogPage serverId="host-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy command for Update checkout" }));
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
    expect(copy).toHaveBeenCalledWith("paseo tool sync");
  });

  it("reports clipboard failure without claiming the command was copied", async () => {
    copy.mockRejectedValue(new Error("Clipboard unavailable"));
    render(<ToolCatalogPage serverId="host-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy command for Update checkout" }));
    await waitFor(() => expect(screen.getByText("Could not copy the command")).toBeTruthy());
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("keeps tools visible alongside configuration errors and the Host config path", () => {
    state.configError = "Invalid JSON";
    render(<ToolCatalogPage serverId="host-a" />);
    expect(screen.getByText("Custom tool configuration error")).toBeTruthy();
    expect(screen.getByText("Invalid JSON")).toBeTruthy();
    expect(screen.getByText("Host configuration: /host/tools.json")).toBeTruthy();
    expect(screen.getByText("Update checkout")).toBeTruthy();
  });

  it.each([
    ["offline", "This Host is offline. Connect to view its CLI tools."],
    ["unsupported", "Upgrade this Host to view its CLI tools."],
    ["loading", "Loading CLI tools..."],
    ["error", "Could not load CLI tools"],
  ] as const)("shows %s distinctly without stale tools", (status, message) => {
    state.status = status;
    state.error = status === "error" ? "Host read failed" : null;
    render(<ToolCatalogPage serverId="host-a" />);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText("Update checkout")).toBeNull();
  });

  it("shows an empty catalog and refreshes through the hook", () => {
    state.tools = [];
    render(<ToolCatalogPage serverId="host-a" />);
    expect(screen.getByText("No CLI tools registered on this Host.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(state.refresh).toHaveBeenCalledOnce();
  });

  it("resets filters and copy feedback on Host switches", async () => {
    const view = render(<ToolCatalogPage serverId="host-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy command for Print summary" }));
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    view.rerender(<ToolCatalogPage serverId="host-b" />);
    expect(screen.getByText("Update checkout")).toBeTruthy();
    expect(screen.queryByText("Copied")).toBeNull();
  });
});
