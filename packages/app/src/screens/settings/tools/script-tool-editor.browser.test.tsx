import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ScriptToolEditor } from "./script-tool-editor";
import { SCRIPT_TOOL_TEMPLATES } from "./script-tool-form-model";

const runtime = vi.hoisted(() => ({
  connected: true,
  client: {
    inspectCliTool: vi.fn(),
    saveCliTool: vi.fn(),
    deleteCliTool: vi.fn(),
    runCliTool: vi.fn(),
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  runtime.connected = true;
  runtime.client.saveCliTool
    .mockReset()
    .mockImplementation(async (tool) => ({ tool, version: "v1", error: null }));
  runtime.client.runCliTool.mockReset().mockResolvedValue({
    output: null,
    stdout: "null",
    stderr: "invalid result",
    exitCode: 7,
    error: "Output schema mismatch",
  });
});
afterEach(cleanup);

it("renders real multiline monospace editors, replaces a template, preserves a failed-save draft, and tests saved code", async () => {
  const onSaved = vi.fn(async () => {});
  const view = render(
    <I18nextProvider i18n={i18n}>
      <ScriptToolEditor serverId="host-a" onSaved={onSaved} onClose={vi.fn()} />
    </I18nextProvider>,
  );
  const code = (await screen.findByTestId("script-tool-code")) as HTMLTextAreaElement;
  expect(code.tagName).toBe("TEXTAREA");
  expect(getComputedStyle(code).fontFamily).toContain("monospace");
  expect(screen.getByTestId("script-tool-inputSchema").tagName).toBe("TEXTAREA");
  fireEvent.click(screen.getByRole("button", { name: "Python" }));
  fireEvent.click(screen.getByRole("button", { name: "Use template" }));
  expect(code.value).toBe(SCRIPT_TOOL_TEMPLATES.python);
  fireEvent.change(screen.getByTestId("script-tool-id"), { target: { value: "echo_input" } });
  fireEvent.change(screen.getByTestId("script-tool-description"), { target: { value: "Echo" } });
  runtime.client.saveCliTool.mockResolvedValueOnce({
    tool: null,
    version: null,
    error: "Version conflict",
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Version conflict");
  expect(code.value).toBe(SCRIPT_TOOL_TEMPLATES.python);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Tool saved");
  expect(onSaved).toHaveBeenCalledOnce();
  fireEvent.change(code, { target: { value: "unsaved" } });
  fireEvent.click(screen.getByRole("button", { name: "Run saved tool" }));
  await screen.findByText("Output schema mismatch");
  expect(screen.getByTestId("script-tool-output").textContent).toBe("null");
  expect(screen.getByTestId("script-tool-stderr").textContent).toBe("invalid result");
  expect(screen.getByTestId("script-tool-exit-code").textContent).toBe("7");
  expect(runtime.client.runCliTool).toHaveBeenCalledWith("echo_input", {});
  runtime.connected = false;
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <ScriptToolEditor serverId="host-a" onSaved={onSaved} onClose={vi.fn()} />
    </I18nextProvider>,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Run saved tool" }).getAttribute("aria-disabled"),
    ).toBe("true"),
  );
  expect(code.value).toBe("unsaved");
});
