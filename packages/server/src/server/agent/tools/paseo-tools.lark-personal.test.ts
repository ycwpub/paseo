import { describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  createPaseoAgentToolManifest,
  createPaseoToolCatalog,
  type PaseoToolHostDependencies,
} from "./paseo-tools.js";

function setup(patch: Partial<PaseoToolHostDependencies> = {}) {
  const call = vi.fn(async () => ({ status: "sent", messageId: "456" }));
  const dependencies: PaseoToolHostDependencies = {
    agentManager: {
      getAgent: vi.fn(() => ({ id: "ordinary" })),
      getPluginTools: vi.fn(() => []),
    } as never,
    agentStorage: {} as never,
    providerSnapshotManager: {} as never,
    logger: createTestLogger(),
    callerAgentId: "ordinary",
    larkPersonalTools: { call },
    ...patch,
  };
  return { call, dependencies, catalog: createPaseoToolCatalog(dependencies) };
}
describe("ordinary Agent personal Lark tools", () => {
  it("discovers and invokes sending without a Lark task binding", async () => {
    const { catalog, call } = setup();
    expect(
      [...catalog.tools.keys()].filter((name) => name.startsWith("lark_personal_")),
    ).toHaveLength(6);
    expect(
      await catalog.executeTool("lark_personal_send", {
        accountId: "account",
        accountVersion: 1,
        chatId: "123",
        text: "Hello",
        requestId: "req",
      }),
    ).toMatchObject({ structuredContent: { status: "sent" } });
    expect(call).toHaveBeenCalledWith(
      "agent:ordinary",
      "send",
      expect.objectContaining({ chatId: "123" }),
    );
  });
  it("exposes tools in launch manifests and top-level catalogs", () => {
    const { dependencies } = setup({ callerAgentId: undefined });
    expect(createPaseoAgentToolManifest(dependencies).tools.has("lark_personal_send")).toBe(true);
    expect(createPaseoToolCatalog(dependencies).tools.has("lark_personal_accounts")).toBe(true);
  });
  it("enforces per-tool policy and read-only permissions", () => {
    expect(
      setup({ paseoToolPolicy: { disabledTools: ["lark_personal_send"] } }).catalog.tools.has(
        "lark_personal_send",
      ),
    ).toBe(false);
    const { catalog } = setup({ allowedPermissions: new Set(["workspace.read"]) });
    expect(catalog.tools.has("lark_personal_accounts")).toBe(true);
    expect(catalog.tools.has("lark_personal_reply")).toBe(false);
  });
  it("honors disabled tools and managed network policy", async () => {
    expect(
      setup({ paseoToolPolicy: { enabled: false } }).catalog.tools.has("lark_personal_send"),
    ).toBe(false);
    const { catalog, call } = setup({ isManagedEgressEnabled: () => true });
    expect(catalog.getTool("lark_personal_send")).toBeUndefined();
    await expect(catalog.executeTool("lark_personal_send", {})).rejects.toThrow(
      "Host network policy",
    );
    expect(call).not.toHaveBeenCalled();
  });
  it("does not register an unavailable service", () => {
    expect(setup({ larkPersonalTools: undefined }).catalog.tools.has("lark_personal_send")).toBe(
      false,
    );
  });
});
