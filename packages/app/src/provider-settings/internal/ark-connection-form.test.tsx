// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { useArkModelForm, useArkProviderForm } from "./ark-connection-form";

const state = vi.hoisted(() => ({
  manage: vi.fn(),
  refresh: vi.fn(),
  invalidate: vi.fn(),
  client: null as null | { manageArkConnection: ReturnType<typeof vi.fn> },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate, setQueryData: vi.fn() }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { providers: {}, arkConnections: {} } }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/contexts/toast-api-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: state.refresh }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const diagnostic = {
  credential: { envVar: "ARK_API_KEY", status: "available" as const },
  agents: [{ agent: "codex" as const, status: "available" as const }],
  warnings: [],
  verified: true,
};
const result: ArkConnectionResult = {
  connections: {},
  diagnostic,
  providerIds: [],
  saved: false,
};
const connection: ArkConnection = {
  id: "ark-existing",
  providerType: "ark",
  providerName: "Saved provider",
  endpoint: "ep-one",
  api_key: "ARK_API_KEY",
  base_url: "https://ark-cn-beijing.bytedance.net/api",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
  name: "One",
  contextWindow: 64000,
  defaultModelId: "one",
  models: {
    one: {
      endpoint: "ep-one",
      name: "One",
      agents: ["codex"],
      metadata: { contextWindow: 64000, source: "response" },
    },
    two: { endpoint: "ep-two", name: "Two", agents: ["codex"] },
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  state.client = { manageArkConnection: state.manage };
  state.manage.mockResolvedValue(result);
  state.invalidate.mockResolvedValue(undefined);
  state.refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Ark provider form", () => {
  function setup(existing?: ArkConnection) {
    const onSaved = vi.fn();
    const hook = renderHook(
      ({ visible }) =>
        useArkProviderForm({ serverId: "remote", visible, connection: existing, onSaved }),
      { initialProps: { visible: true } },
    );
    if (!existing) {
      act(() => {
        hook.result.current.change("api_key", "ARK_API_KEY");
      });
    }
    return { ...hook, onSaved };
  }

  it("uses approved provider defaults and checks without calling the model", async () => {
    const hook = setup();
    await act(() => hook.result.current.run("check"));
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "check",
        connection: expect.objectContaining({
          api_key: "ARK_API_KEY",
          base_url: "https://ark-cn-beijing.bytedance.net/api",
          wire_api: "responses",
          addTerminal: false,
          endpoint: "",
          agents: [],
          models: {},
        }),
      }),
    );
    expect(state.refresh).not.toHaveBeenCalled();
    expect(hook.result.current.diagnostic?.verified).toBe(true);
  });

  it("rejects credential values without RPC", async () => {
    const hook = setup();
    act(() => hook.result.current.change("api_key", "sk-secret-value"));
    await act(() => hook.result.current.run("check"));
    expect(hook.result.current.fieldErrors.api_key).toBe("arkConnections.validation.api_key");
    expect(state.manage).not.toHaveBeenCalled();
  });

  it("preserves every model while dropping metadata when the wire API changes", async () => {
    const hook = setup(connection);
    act(() => hook.result.current.change("wire_api", "messages"));
    state.manage.mockResolvedValueOnce({ ...result, saved: true });
    await act(() => hook.result.current.run("save"));
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          id: "ark-existing",
          wire_api: "messages",
          providerName: "Saved provider",
          models: expect.objectContaining({
            one: expect.objectContaining({ endpoint: "ep-one", name: "One", metadata: undefined }),
            two: expect.objectContaining({ endpoint: "ep-two", name: "Two" }),
          }),
        }),
      }),
    );
    expect(state.manage.mock.calls[0][0].expectedConnection).toEqual(connection);
    expect(hook.onSaved).toHaveBeenCalledWith(expect.objectContaining({ saved: true }));
  });
});

describe("Ark model form", () => {
  function setup(existing: ArkConnection, modelId?: string) {
    const onSaved = vi.fn();
    const hook = renderHook(
      ({ visible }) =>
        useArkModelForm({ serverId: "remote", visible, connection: existing, modelId, onSaved }),
      { initialProps: { visible: true } },
    );
    if (!modelId) {
      act(() => {
        hook.result.current.change("endpoint", "ep-three");
        hook.result.current.change("name", "Third");
      });
    }
    return { ...hook, onSaved };
  }

  it("adds a model under a provider without replacing other models or provider fields", async () => {
    const hook = setup(connection);
    state.manage.mockResolvedValueOnce({ ...result, saved: true });
    await act(() => hook.result.current.run("save"));
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          id: "ark-existing",
          providerName: "Saved provider",
          api_key: "ARK_API_KEY",
          wire_api: "responses",
          models: expect.objectContaining({
            one: expect.objectContaining({ endpoint: "ep-one", name: "One" }),
            two: expect.objectContaining({ endpoint: "ep-two", name: "Two" }),
            "ep-three": expect.objectContaining({ endpoint: "ep-three", name: "Third" }),
          }),
        }),
      }),
    );
    expect(hook.onSaved).toHaveBeenCalledWith(expect.objectContaining({ saved: true }));
  });

  it("rejects malformed endpoints and zero context without RPC", async () => {
    const hook = setup(connection);
    act(() => hook.result.current.change("endpoint", "bad endpoint"));
    await act(() => hook.result.current.run("test"));
    expect(hook.result.current.fieldErrors.endpoint).toBe("arkConnections.validation.endpoint");
    act(() => {
      hook.result.current.change("endpoint", "ep-three");
      hook.result.current.change("contextWindow", "0");
    });
    await act(() => hook.result.current.run("save"));
    expect(hook.result.current.fieldErrors.contextWindow).toBe(
      "arkConnections.validation.contextWindow",
    );
    expect(state.manage).not.toHaveBeenCalled();
  });

  it("preserves response-derived metadata on a name-only edit by stable id", async () => {
    const hook = setup(connection, "one");
    act(() => hook.result.current.change("name", "Renamed"));
    state.manage.mockResolvedValueOnce({ ...result, saved: true });
    await act(() => hook.result.current.run("save"));
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          id: "ark-existing",
          defaultModelId: "one",
          models: expect.objectContaining({
            one: expect.objectContaining({
              name: "Renamed",
              metadata: { contextWindow: 64000, source: "response" },
            }),
          }),
        }),
      }),
    );
    expect(state.manage.mock.calls[0][0].expectedConnection).toEqual(connection);
  });

  it("does not overwrite another saved model when an edit selects its endpoint", async () => {
    const hook = setup(connection, "one");
    act(() => hook.result.current.change("endpoint", "ep-two"));
    act(() => hook.result.current.change("name", "Overwrite"));
    state.manage.mockResolvedValueOnce({ ...result, saved: true });
    await act(() => hook.result.current.run("save"));
    expect(state.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "save",
        connection: expect.objectContaining({
          models: expect.objectContaining({
            two: expect.objectContaining({ endpoint: "ep-two", name: "Two" }),
          }),
        }),
      }),
    );
    expect(state.manage.mock.calls[0][0].connection.models.one.name).toBe("One");
  });
});
