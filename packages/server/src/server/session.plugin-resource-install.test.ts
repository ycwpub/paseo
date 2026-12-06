import { describe, expect, it, vi } from "vitest";
import { Session } from "./session.js";

interface InstallDispatcher {
  dispatchPluginRuntimeDirectoryMessage(message: unknown): Promise<void>;
}

function createDispatcher(unified: boolean) {
  const plugin = { id: "mixed-plugin", path: "/tmp/mixed-plugin", status: "running" };
  const runtime = {
    installSource: vi.fn(async () => plugin),
    installDirectory: vi.fn(async () => plugin),
  };
  const service = {
    installSource: vi.fn(async () => plugin),
    installDirectory: vi.fn(async () => plugin),
  };
  const emit = vi.fn();
  const session = Object.assign(Object.create(Session.prototype), {
    pluginRuntime: runtime,
    pluginService: unified ? service : null,
    emit,
  }) as InstallDispatcher;
  return { session, runtime, service, emit, plugin };
}

describe("Session plugin installation ownership", () => {
  it("installs source resources through the unified lifecycle", async () => {
    const f = createDispatcher(true);
    await f.session.dispatchPluginRuntimeDirectoryMessage({
      type: "plugin.source.install.request",
      requestId: "source-request",
      source: "/tmp/mixed-plugin",
      id: "mixed-plugin",
      ref: "main",
    });
    expect(f.service.installSource).toHaveBeenCalledWith({
      source: "/tmp/mixed-plugin",
      id: "mixed-plugin",
      ref: "main",
    });
    expect(f.runtime.installSource).not.toHaveBeenCalled();
    expect(f.emit).toHaveBeenCalledWith({
      type: "plugin.source.install.response",
      payload: { requestId: "source-request", plugin: f.plugin },
    });
  });

  it("installs directory resources through the unified lifecycle", async () => {
    const f = createDispatcher(true);
    await f.session.dispatchPluginRuntimeDirectoryMessage({
      type: "plugin.directory.install.request",
      requestId: "directory-request",
      path: "/tmp/mixed-plugin",
      id: "mixed-plugin",
    });
    expect(f.service.installDirectory).toHaveBeenCalledWith({
      path: "/tmp/mixed-plugin",
      id: "mixed-plugin",
    });
    expect(f.runtime.installDirectory).not.toHaveBeenCalled();
    expect(f.emit).toHaveBeenCalledWith({
      type: "plugin.directory.install.response",
      payload: { requestId: "directory-request", plugin: f.plugin },
    });
  });

  it.each(["source", "directory"] as const)(
    "preserves runtime-only %s installations without a resource service",
    async (kind) => {
      const f = createDispatcher(false);
      await f.session.dispatchPluginRuntimeDirectoryMessage(
        kind === "source"
          ? {
              type: "plugin.source.install.request",
              requestId: "runtime",
              source: "/tmp/mixed-plugin",
            }
          : {
              type: "plugin.directory.install.request",
              requestId: "runtime",
              path: "/tmp/mixed-plugin",
            },
      );
      expect(
        kind === "source" ? f.runtime.installSource : f.runtime.installDirectory,
      ).toHaveBeenCalledOnce();
    },
  );
});
