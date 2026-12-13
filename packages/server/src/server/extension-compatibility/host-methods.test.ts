import { expect, test } from "vitest";
import {
  HostMethodRegistry,
  createPersonaHostMethods,
  HOST_METHOD_WHITELIST,
  type HostMethod,
} from "./host-methods.js";

const noop: HostMethod = async () => null;
const context = {
  token: "t",
  principal: "alice",
  runId: "r",
  contribution: "secret_providers:demo",
};

test("host method whitelist rejects unknown and duplicate registrations", () => {
  expect(HOST_METHOD_WHITELIST.has("secrets.resolve")).toBe(true);
  expect(HOST_METHOD_WHITELIST.has("ui.render")).toBe(false);
  expect(HOST_METHOD_WHITELIST.has("host.file_read")).toBe(false);
  const registry = new HostMethodRegistry();
  registry.register("secrets.resolve", noop);
  expect(() => registry.register("secrets.resolve", noop)).toThrow(/Duplicate/);
  expect(() => registry.register("unknown.method", noop)).toThrow(/not whitelisted/);
  expect(registry.build()).toEqual({ "secrets.resolve": noop });
});

test("routes typed secret/cloud/offload/code-intel/shortcut capabilities to host services", async () => {
  const calls: string[] = [];
  const methods = createPersonaHostMethods({
    secrets: {
      describe: async () => (calls.push("secrets.describe"), { providers: [] }),
      resolve: async () => (calls.push("secrets.resolve"), { value: "x" }),
    },
    cloud: {
      instances: async () => (calls.push("cloud.instances"), { instances: [] }),
      instance: async () => (calls.push("cloud.instance"), {}),
      action: async () => (calls.push("cloud.action"), {}),
      snapshots: async () => (calls.push("cloud.snapshots"), { snapshots: [] }),
    },
    offload: {
      inventory: async () => (calls.push("offload.inventory"), {}),
      run: async () => (calls.push("offload.run"), {}),
      job: async () => (calls.push("offload.job"), {}),
    },
    codeIntelligence: {
      status: async () => (calls.push("code_intel.status"), {}),
      definition: async () => (calls.push("code_intel.definition"), { locations: [] }),
      implementation: async () => (calls.push("code_intel.implementation"), { locations: [] }),
      references: async () => (calls.push("code_intel.references"), { locations: [] }),
      hover: async () => (calls.push("code_intel.hover"), {}),
      symbols: async () => (calls.push("code_intel.symbols"), { symbols: [] }),
    },
    shortcut: {
      run: async () => (calls.push("shortcut.run"), { result: "ok" }),
    },
  });
  expect(Object.keys(methods).sort()).toEqual([
    "cloud.action",
    "cloud.instance",
    "cloud.instances",
    "cloud.snapshots",
    "code_intel.definition",
    "code_intel.hover",
    "code_intel.implementation",
    "code_intel.references",
    "code_intel.status",
    "code_intel.symbols",
    "offload.inventory",
    "offload.job",
    "offload.run",
    "secrets.describe",
    "secrets.resolve",
    "shortcut.run",
  ]);
  await methods["shortcut.run"]!(context, { id: "s" }, new AbortController().signal);
  await methods["secrets.resolve"]!(context, { id: "k" }, new AbortController().signal);
  expect(calls).toContain("shortcut.run");
  expect(calls).toContain("secrets.resolve");
  expect(methods["ui.render"]).toBeUndefined();
});
