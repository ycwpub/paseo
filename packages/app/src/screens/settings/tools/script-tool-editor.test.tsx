/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScriptToolEditor } from "./script-tool-editor";

const runtime = vi.hoisted(() => ({
  connected: true,
  client: {
    inspectCliTool: vi.fn(),
    saveCliTool: vi.fn(),
    deleteCliTool: vi.fn(),
    runCliTool: vi.fn(),
  },
}));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: confirm }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ children }: { children: React.ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
}));

const tool = {
  id: "summary",
  description: "Summarize",
  type: "python" as const,
  code: "print('{}')",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object" },
};
beforeEach(() => {
  runtime.connected = true;
  runtime.client.inspectCliTool.mockReset().mockResolvedValue({ tool, version: "v1", error: null });
  runtime.client.saveCliTool.mockReset().mockImplementation(async (saved) => ({
    tool: saved,
    version: "v2",
    error: null,
  }));
  runtime.client.deleteCliTool.mockReset().mockResolvedValue({ id: tool.id, error: null });
  confirm.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

it("renders a full-page form, refreshes after save, then returns to the tools list", async () => {
  const events: string[] = [];
  const onSaved = vi.fn(async () => {
    events.push("refresh");
  });
  const onClose = vi.fn(() => {
    events.push("return");
  });
  render(<ScriptToolEditor serverId="host-a" onSaved={onSaved} onClose={onClose} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.change(screen.getByTestId("script-tool-id"), { target: { value: "echo_input" } });
  fireEvent.change(screen.getByTestId("script-tool-description"), { target: { value: "Echo" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(events).toEqual(["refresh", "return"]));
  expect(runtime.client.saveCliTool).toHaveBeenCalledWith(
    expect.objectContaining({ id: "echo_input", type: "bash" }),
    null,
  );
});

it("keeps edits on the page when save fails", async () => {
  runtime.client.saveCliTool.mockResolvedValue({
    tool: null,
    version: null,
    error: "Version conflict",
  });
  const onClose = vi.fn();
  const onSaved = vi.fn(async () => {});
  render(<ScriptToolEditor serverId="host-a" id="summary" onSaved={onSaved} onClose={onClose} />);
  const code = await screen.findByTestId("script-tool-code");
  fireEvent.change(code, { target: { value: "draft code" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Version conflict");
  expect((code as HTMLTextAreaElement).value).toBe("draft code");
  expect(onClose).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

it("deletes only after confirmation, refreshes and returns using the inspected version", async () => {
  const onClose = vi.fn();
  const onSaved = vi.fn(async () => {});
  render(<ScriptToolEditor serverId="host-a" id="summary" onSaved={onSaved} onClose={onClose} />);
  await screen.findByTestId("script-tool-code");
  confirm.mockResolvedValueOnce(false);
  fireEvent.click(screen.getByRole("button", { name: "Delete tool" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(runtime.client.deleteCliTool).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete tool" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(runtime.client.deleteCliTool).toHaveBeenCalledWith("summary", "v1");
  expect(onSaved).toHaveBeenCalledOnce();
});
