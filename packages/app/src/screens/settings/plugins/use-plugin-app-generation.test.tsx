// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginAppState } from "@getpaseo/protocol/messages";
import { usePluginAppGeneration } from "./use-plugin-app-generation";

afterEach(cleanup);

const app: PluginAppState = {
  pluginId: "generator",
  appId: "page",
  projectId: "project-a",
  defaultAgent: { provider: "codex", model: "real-model" },
  knowledge: "",
  data: {},
  document: { version: 1, title: "Generated", components: [] },
  conversation: [],
  createdAt: "2026-12-06T09:00:00Z",
  updatedAt: "2026-12-06T09:00:01Z",
};

function deferred() {
  let resolve!: (value: { app: PluginAppState | null; error: string | null }) => void;
  const promise = new Promise<{ app: PluginAppState | null; error: string | null }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup() {
  const response = deferred();
  const client = { generatePluginApp: vi.fn(() => response.promise) };
  const onGenerated = vi.fn();
  const input = {
    active: true,
    client,
    pluginId: "generator",
    appId: "page",
    projectId: "project-a",
    onGenerated,
  };
  const hook = renderHook(usePluginAppGeneration, { initialProps: input });
  return { ...hook, input, client, onGenerated, response };
}

describe("Project page generation", () => {
  it("submits the current Project once and delivers the generated document", async () => {
    const test = setup();
    act(() => test.result.current.setPrompt("  Generate the requested page  "));
    let work!: Promise<void>;
    act(() => {
      work = test.result.current.generate();
      void test.result.current.generate();
    });
    expect(test.client.generatePluginApp).toHaveBeenCalledExactlyOnceWith(
      "generator",
      "page",
      "project-a",
      "Generate the requested page",
    );
    expect(test.result.current.generating).toBe(true);
    await act(async () => {
      test.response.resolve({ app, error: null });
      await work;
    });
    expect(test.onGenerated).toHaveBeenCalledExactlyOnceWith(app);
    expect(test.result.current.generating).toBe(false);
  });

  it("rejects a late response after switching Project and clears the draft", async () => {
    const test = setup();
    act(() => test.result.current.setPrompt("Generate for A"));
    let work!: Promise<void>;
    act(() => {
      work = test.result.current.generate();
    });
    test.rerender({ ...test.input, projectId: "project-b" });
    expect(test.result.current.prompt).toBe("");
    await act(async () => {
      test.response.resolve({ app, error: null });
      await work;
    });
    expect(test.onGenerated).not.toHaveBeenCalled();
    expect(test.result.current.error).toBeNull();
  });

  it("does not start another request while unavailable", async () => {
    const test = setup();
    test.rerender({ ...test.input, active: false });
    act(() => test.result.current.setPrompt("Generate"));
    await act(() => test.result.current.generate());
    expect(test.client.generatePluginApp).not.toHaveBeenCalled();
  });

  it("shows a server rejection without replacing the existing page", async () => {
    const test = setup();
    act(() => test.result.current.setPrompt("Generate"));
    let work!: Promise<void>;
    act(() => {
      work = test.result.current.generate();
    });
    await act(async () => {
      test.response.resolve({ app: null, error: "Provider unavailable" });
      await work;
    });
    expect(test.result.current.error).toBe("Provider unavailable");
    expect(test.onGenerated).not.toHaveBeenCalled();
    expect(test.result.current.generating).toBe(false);
  });
});
