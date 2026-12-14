// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { useArkConnectionForm } from "./ark-connection-form";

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
const existingConnection: ArkConnection = {
  id: "ark-existing",
  endpoint: "ep-example",
  api_key: "ARK_API_KEY",
  base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
  name: "Original",
  metadata: {
    contextWindow: 64000,
    reasoningEfforts: ["low", "high"],
    model: "ark-model",
    inputModalities: ["text", "image"],
    source: "response",
  },
};
function expectConnection(
  action: string,
  connection: Omit<ArkConnection, "id"> & { id?: string },
  modelId = connection.endpoint,
) {
  expect(state.manage).toHaveBeenCalledWith(
    expect.objectContaining({
      action,
      connection: expect.objectContaining({
        ...connection,
        defaultModelId: modelId,
        models: {
          [modelId]: expect.objectContaining({
            endpoint: connection.endpoint,
            name: connection.name,
            contextWindow: connection.contextWindow,
            agents: connection.agents,
          }),
        },
      }),
    }),
  );
  expect(state.manage.mock.calls.at(-1)?.[0].connection.models[modelId].metadata).toEqual(
    connection.metadata,
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setup(connection?: ArkConnection) {
  const onSaved = vi.fn();
  const hook = renderHook(
    ({ visible }) =>
      useArkConnectionForm({
        serverId: "remote",
        visible,
        connection,
        onSaved,
      }),
    { initialProps: { visible: true } },
  );
  if (!connection) {
    act(() => {
      hook.result.current.change("endpoint", "ep-example");
      hook.result.current.change("api_key", "ARK_API_KEY");
    });
  }
  return { ...hook, onSaved };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.client = { manageArkConnection: state.manage };
  state.manage.mockResolvedValue(result);
  state.invalidate.mockResolvedValue(undefined);
  state.refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Ark form behavior", () => {
  it("uses approved defaults and checks without testing the model", async () => {
    const hook = setup();
    await act(() => hook.result.current.run("check"));
    expectConnection("check", {
      endpoint: "ep-example",
      api_key: "ARK_API_KEY",
      base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
      wire_api: "responses",
      agents: ["codex"],
      addTerminal: false,
    });
    expect(state.refresh).not.toHaveBeenCalled();
    expect(hook.result.current.diagnostic?.verified).toBe(true);
  });

  it("rejects credential values, malformed endpoints and zero context without RPC", async () => {
    const hook = setup();
    act(() => hook.result.current.change("api_key", "sk-secret-value"));
    await act(() => hook.result.current.run("check"));
    expect(hook.result.current.fieldErrors.api_key).toBe("arkConnections.validation.api_key");
    act(() => {
      hook.result.current.change("api_key", "ARK_API_KEY");
      hook.result.current.change("endpoint", "bad endpoint");
    });
    await act(() => hook.result.current.run("test"));
    expect(hook.result.current.fieldErrors.endpoint).toBe("arkConnections.validation.endpoint");
    act(() => {
      hook.result.current.change("endpoint", "ep-example");
      hook.result.current.change("contextWindow", "0");
    });
    await act(() => hook.result.current.run("save"));
    expect(hook.result.current.fieldErrors.contextWindow).toBe(
      "arkConnections.validation.contextWindow",
    );
    expect(state.manage).not.toHaveBeenCalled();
  });

  it("invalidates completed and in-flight diagnostics on any input change", async () => {
    const hook = setup();
    await act(() => hook.result.current.run("test"));
    act(() => hook.result.current.change("name", "Renamed"));
    expect(hook.result.current.diagnostic).toBeNull();
    const pending = deferred<ArkConnectionResult>();
    state.manage.mockReturnValueOnce(pending.promise);
    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("test");
    });
    act(() => hook.result.current.change("wire_api", "messages"));
    await act(async () => {
      pending.resolve(result);
      await running;
    });
    expect(hook.result.current.diagnostic).toBeNull();
  });

  it("preserves inputs after a failed request and offers a localized old-host error", async () => {
    const hook = setup();
    state.manage.mockRejectedValueOnce(new Error("Unknown message type ark_connection_request"));
    await act(() => hook.result.current.run("test"));
    expect(hook.result.current.error).toBe("arkConnections.errors.unsupported");
    expect(hook.result.current.values.endpoint).toBe("ep-example");
    expect(hook.result.current.values.api_key).toBe("ARK_API_KEY");
    state.client = {} as typeof state.client;
    hook.rerender({ visible: true });
    await act(() => hook.result.current.run("check"));
    expect(hook.result.current.error).toBe("arkConnections.errors.unsupported");
  });

  it("does not update or navigate after a sheet closes, but refreshes a successful save", async () => {
    const hook = setup();
    const pending = deferred<ArkConnectionResult>();
    state.manage.mockReturnValueOnce(pending.promise);
    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("save");
    });
    act(() => hook.result.current.close());
    hook.rerender({ visible: false });
    await act(async () => {
      pending.resolve({ ...result, saved: true });
      await running;
    });
    expect(hook.onSaved).not.toHaveBeenCalled();
    expect(hook.result.current.diagnostic).toBeNull();
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["daemon-config", "remote"] });
    expect(state.refresh).toHaveBeenCalledOnce();
  });

  it("saves edits by stable id with all selected agents and terminal preference", async () => {
    const onSaved = vi.fn();
    const hook = renderHook(() =>
      useArkConnectionForm({
        serverId: "remote",
        visible: true,
        connection: {
          id: "ark-existing",
          endpoint: "ep-example",
          api_key: "ARK_API_KEY",
          base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
          wire_api: "messages",
          agents: ["claude", "traecli", "opencode"],
          addTerminal: true,
          contextWindow: 64000,
        },
        onSaved,
      }),
    );
    state.manage.mockResolvedValueOnce({ ...result, saved: true, providerIds: ["managed"] });
    await act(() => hook.result.current.run("save"));
    expect(state.manage.mock.calls[0][0].connection).toMatchObject({
      id: "ark-existing",
      agents: ["claude", "traecli", "opencode"],
      addTerminal: true,
      contextWindow: 64000,
    });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ saved: true }));
    await waitFor(() => expect(state.refresh).toHaveBeenCalledOnce());
  });

  it("preserves response-derived metadata on a name-only edit", async () => {
    const hook = setup(existingConnection);
    act(() => hook.result.current.change("name", "Renamed"));
    state.manage.mockResolvedValueOnce({ ...result, saved: true });
    await act(() => hook.result.current.run("save"));
    expectConnection("save", { ...existingConnection, name: "Renamed" });
    expect(state.manage.mock.calls[0][0].expectedConnection).toEqual(existingConnection);
    expect(hook.onSaved).toHaveBeenCalledWith(expect.objectContaining({ saved: true }));
  });

  it.each([
    ["96000", 96000],
    ["", undefined],
  ])("keeps the explicit context edit %j separate from metadata", async (value, contextWindow) => {
    const hook = setup({ ...existingConnection, contextWindow: 128000 });
    act(() => hook.result.current.change("contextWindow", value));
    await act(() => hook.result.current.run("save"));
    expectConnection("save", { ...existingConnection, contextWindow });
  });

  it.each([
    ["endpoint", "ep-other"],
    ["base_url", "https://ark-cn-shanghai.bytedance.net/api/v3"],
    ["wire_api", "messages"],
  ] as const)("drops existing metadata when %s changes", async (field, value) => {
    const hook = setup(existingConnection);
    act(() => hook.result.current.change(field, value));
    await act(() => hook.result.current.run("save"));
    expectConnection(
      "save",
      { ...existingConnection, [field]: value, metadata: undefined },
      existingConnection.endpoint,
    );
  });

  it("does not report success when save returns saved false", async () => {
    const hook = setup();
    await act(() => hook.result.current.run("save"));
    expect(hook.onSaved).not.toHaveBeenCalled();
    expect(hook.result.current.error).toBe("arkConnections.errors.notSaved");
  });

  it.each([
    "Ark connection changed on disk; reload and retry",
    "Provider ark-codex changed on disk; reload and retry",
    "Terminal profiles changed on disk; reload and retry",
  ])("localizes a disk conflict and preserves inputs: %s", async (message) => {
    const hook = setup();
    state.manage.mockRejectedValueOnce(new Error(message));
    await act(() => hook.result.current.run("save"));
    expect(hook.result.current.error).toBe("arkConnections.errors.conflict");
    expect(hook.result.current.values.endpoint).toBe("ep-example");
    expect(hook.result.current.values.api_key).toBe("ARK_API_KEY");
    expect(hook.onSaved).not.toHaveBeenCalled();
  });

  it("localizes identity conflicts and preserves inputs", async () => {
    const hook = setup();
    state.manage.mockRejectedValueOnce(
      new Error("Ark service identity conflicts with another connection; reload and retry"),
    );
    await act(() => hook.result.current.run("save"));
    expect(hook.result.current.error).toBe("arkConnections.errors.identityConflict");
    expect(hook.result.current.values.endpoint).toBe("ep-example");
    expect(hook.result.current.values.api_key).toBe("ARK_API_KEY");
    expect(hook.onSaved).not.toHaveBeenCalled();
  });

  it("reports the client's no-response deadline as an unsupported host", async () => {
    const hook = setup();
    state.manage.mockRejectedValueOnce(
      Object.assign(new Error("No response to ark_connection_request after 120000ms"), {
        code: "DAEMON_REQUEST_TIMEOUT",
      }),
    );
    await act(() => hook.result.current.run("test"));
    expect(hook.result.current.error).toBe("arkConnections.errors.unsupported");
    expect(hook.result.current.values.endpoint).toBe("ep-example");
    expect(hook.onSaved).not.toHaveBeenCalled();
  });

  it("blocks duplicate requests while changed inputs await the old model test", async () => {
    const hook = setup();
    const pending = deferred<ArkConnectionResult>();
    state.manage.mockReturnValueOnce(pending.promise);
    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("test");
    });
    act(() => hook.result.current.change("name", "Changed"));
    await act(() => hook.result.current.run("save"));
    expect(state.manage).toHaveBeenCalledOnce();
    await act(async () => {
      pending.resolve(result);
      await running;
    });
    expect(hook.result.current.busy).toBeNull();
    expect(hook.result.current.diagnostic).toBeNull();
  });

  it("reports a persisted save separately from a failed provider refresh", async () => {
    const hook = setup();
    state.manage.mockResolvedValueOnce({ ...result, saved: true });
    state.refresh.mockRejectedValueOnce(new Error("refresh failed"));
    await act(() => hook.result.current.run("save"));
    expect(hook.onSaved).toHaveBeenCalledWith(expect.objectContaining({ saved: true }), true);
    expect(hook.result.current.error).toBeNull();
  });
});
