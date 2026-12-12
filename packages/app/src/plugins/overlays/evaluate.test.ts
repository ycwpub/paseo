import { describe, expect, it, vi } from "vitest";
import { runPluginClientBundle, type PluginClientRuntime } from "../evaluate";

const runtime = {} as PluginClientRuntime;
function bundle(body: string) {
  return `(function(require) { return { default(client) {
    function Component() { return null; }
    ${body}
    return function() {};
  } }; })`;
}
function evaluate(body: string, onChange = () => {}) {
  return runPluginClientBundle(
    { serverId: "host", pluginId: "pet" },
    bundle(body),
    runtime,
    onChange,
  );
}

describe("plugin overlay contributions", () => {
  it("registers separately from screens and releases registrations on cleanup", async () => {
    const plugin = evaluate('client.addOverlay({ id: "pet", Component });');
    expect(plugin.overlays.map((item) => item.id)).toEqual(["pet"]);
    expect(plugin.surfaces).toEqual([]);
    await plugin.cleanup();
    await plugin.cleanup();
    expect(plugin.overlays).toEqual([]);
  });

  it.each([
    ["null", "addOverlay takes { id, Component }"],
    ['{ id: "Bad", Component }', "Invalid overlay id"],
    ["{ Component }", "Invalid overlay id"],
    ['{ id: "pet", Component: "div" }', "Overlay pet is not a component"],
    ['{ id: "pet" }', "Overlay pet is not a component"],
  ])("rejects malformed registrations: %s", (input, error) => {
    expect(() => evaluate(`client.addOverlay(${input});`)).toThrow(error);
  });

  it("rejects duplicate ids within an installation", () => {
    expect(() =>
      evaluate(`
      client.addOverlay({ id: "pet", Component });
      client.addOverlay({ id: "pet", Component });
    `),
    ).toThrow("Duplicate overlay: pet");
  });

  it("accepts memo and forwardRef components", async () => {
    const plugin = evaluate(`
      const React = require("react");
      client.addOverlay({ id: "memo", Component: React.memo(Component) });
      client.addOverlay({ id: "ref", Component: React.forwardRef(Component) });
    `);
    expect(plugin.overlays).toHaveLength(2);
    await plugin.cleanup();
  });

  it("notifies live changes, supports id reuse, and prevents registration after teardown", async () => {
    const onChange = vi.fn();
    const plugin = evaluate(
      `
      globalThis.__overlayClient = client;
      globalThis.__removeOverlay = client.addOverlay({ id: "pet", Component });
    `,
      onChange,
    );
    const client = Reflect.get(globalThis, "__overlayClient");
    const remove = Reflect.get(globalThis, "__removeOverlay");
    try {
      expect(onChange).not.toHaveBeenCalled();
      remove();
      remove();
      expect(onChange).toHaveBeenCalledTimes(1);
      client.addOverlay({ id: "pet", Component: () => null });
      expect(onChange).toHaveBeenCalledTimes(2);
      await plugin.cleanup();
      expect(plugin.overlays).toEqual([]);
      expect(() => client.addOverlay({ id: "late", Component: () => null })).toThrow(
        "Plugin has stopped",
      );
    } finally {
      Reflect.deleteProperty(globalThis, "__overlayClient");
      Reflect.deleteProperty(globalThis, "__removeOverlay");
    }
  });
});
