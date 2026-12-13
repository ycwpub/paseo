import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonaExecutionContext } from "./executor.js";
import { createNativePersonaAdapter } from "./native-adapter.native.js";

const native = vi.hoisted(() => ({
  capabilities: vi.fn(),
  execute: vi.fn(),
  cancelExecution: vi.fn(),
  configureHost: vi.fn(),
  resetHost: vi.fn(),
  receiveURL: vi.fn(),
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native }));
const call = { tool: "clipboard.write", args: { text: "value" } } as const;
function context(controller: AbortController): PersonaExecutionContext {
  return {
    executionId: "claim/result",
    expiresAt: Date.now() + 60_000,
    currentAuthority: () => true,
    signal: controller.signal,
  };
}
describe("native Persona lease bridge", () => {
  beforeEach(() => vi.resetAllMocks());
  it("carries the expiration and synchronously revokes native execution while OS permission is pending", async () => {
    const controller = new AbortController();
    const lease = context(controller);
    let release!: () => void;
    const permission = new Promise<void>((resolve) => {
      release = resolve;
    });
    let revoked = false;
    let writes = 0;
    native.cancelExecution.mockImplementation(() => {
      revoked = true;
    });
    native.execute.mockImplementation(async (_call, bounded) => {
      expect(bounded.expiresAt).toBe(lease.expiresAt);
      await permission;
      if (revoked) return { status: "failed", error: { code: "unavailable", message: "Revoked" } };
      writes++;
      return { status: "succeeded", output: {} };
    });
    const execution = createNativePersonaAdapter().execute(call, lease);
    controller.abort();
    expect(native.cancelExecution).toHaveBeenCalledWith(
      expect.stringContaining("claim/result/"),
      lease.expiresAt,
    );
    release();
    expect((await execution).status).toBe("failed");
    expect(writes).toBe(0);
  });
  it.each(["expired", "revoked", "cancelled"])(
    "does not enter native execution for %s authority",
    async (reason) => {
      const controller = new AbortController();
      const lease = context(controller);
      if (reason === "expired") lease.expiresAt = Date.now();
      if (reason === "revoked") lease.currentAuthority = () => false;
      if (reason === "cancelled") controller.abort();
      expect((await createNativePersonaAdapter().execute(call, lease)).status).toBe("failed");
      expect(native.execute).not.toHaveBeenCalled();
    },
  );
  it("removes cancellation listeners after completion without rewriting the native receipt", async () => {
    const controller = new AbortController();
    native.execute.mockResolvedValue({ status: "succeeded", output: { written: true } });
    expect(await createNativePersonaAdapter().execute(call, context(controller))).toEqual({
      status: "succeeded",
      output: { written: true },
    });
    controller.abort();
    expect(native.cancelExecution).not.toHaveBeenCalled();
  });
  it("advertises only real registered tools and excludes Health until separate opt-in", async () => {
    native.capabilities.mockResolvedValue([
      "maps.search",
      "alarms.list",
      "health.types",
      "shortcuts.run",
      "system.shortcut",
      "fabricated.tool",
    ]);
    const identity = {
      ownerId: "owner",
      deviceId: "device",
      healthOptIn: false,
      callbackScheme: "paseo",
    };
    const adapter = createNativePersonaAdapter(identity);
    await adapter.initialize();
    expect(native.configureHost).toHaveBeenCalledWith(identity);
    expect(await adapter.capabilities()).toEqual(["maps.search", "alarms.list", "shortcuts.run"]);
    expect(
      await createNativePersonaAdapter({ ...identity, healthOptIn: true }).capabilities(),
    ).toContain("health.types");
    await adapter.reset();
    expect(native.resetHost).toHaveBeenCalledOnce();
  });
  it("does not dispatch Health or legacy shortcut bypass calls without local authorization", async () => {
    const adapter = createNativePersonaAdapter({
      ownerId: "owner",
      deviceId: "device",
      healthOptIn: false,
      callbackScheme: "paseo",
    });
    expect(
      (await adapter.execute({ tool: "health.types", args: {} }, context(new AbortController())))
        .status,
    ).toBe("failed");
    expect(
      (
        await adapter.execute(
          { tool: "system.shortcut", args: { name: "bypass" } },
          context(new AbortController()),
        )
      ).status,
    ).toBe("failed");
    expect(native.execute).not.toHaveBeenCalled();
  });
});
