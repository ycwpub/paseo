import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import type { ModelGatewayAction } from "@getpaseo/protocol/model-gateway";
import { ModelGatewayService } from "./service.js";
import { writePrivateFileAtomic } from "../private-files.js";
const fixture = vi.hoisted(() => ({
  python: vi.fn(),
  dependencies: vi.fn(),
  configuration: vi.fn(),
  release: vi.fn(),
  lock: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  register: vi.fn(),
  running: vi.fn(),
  inspect: vi.fn(),
}));
vi.mock("./installation-plan.js", async (original) => ({
  ...(await original<typeof import("./installation-plan.js")>()),
  inspectGatewayInstallation: fixture.inspect,
}));
vi.mock("./installer.js", async (original) => {
  const actual = await original<typeof import("./installer.js")>();
  return {
    ...actual,
    installGatewayPython: fixture.python,
    installLiteLLM: fixture.dependencies,
    writeGatewayConfiguration: fixture.configuration,
  };
});
vi.mock("../process-management/lock.js", () => ({ acquireLock: fixture.lock }));
vi.mock("./autostart.js", () => ({
  GatewayAutostart: class {
    constructor(readonly directory: string) {}
    get unitFile() {
      return path.join(this.directory, "test-launch-agent.plist");
    }
    running = fixture.running;
    start = fixture.start;
    stop = fixture.stop;
    register = fixture.register;
  },
}));
const provider = ArkConnectionSchema.parse({
  id: "ark-test",
  api_key: "TEST_KEY",
  base_url: "https://example.com/v1",
  endpoint: "model",
  agents: ["codex"],
});
let directory: string;
let service: ModelGatewayService;
beforeEach(async () => {
  vi.resetAllMocks();
  directory = await mkdtemp(path.join(os.tmpdir(), "gateway-operation-"));
  service = new ModelGatewayService({ directory });
  fixture.lock.mockResolvedValue(fixture.release);
  fixture.release.mockResolvedValue(undefined);
  fixture.start.mockResolvedValue(undefined);
  fixture.stop.mockResolvedValue(undefined);
  fixture.register.mockResolvedValue(undefined);
  fixture.running.mockResolvedValue(false);
  fixture.inspect.mockImplementation(async () => ({
    paths: { python: "/selected/python", venv: "/selected/venv", litellm: "/selected/packages" },
    canInstall: true,
    items: [
      { component: "python", operation: "reuse", path: "/selected/python" },
      { component: "venv", operation: "create", path: "/selected/venv" },
      { component: "litellm", operation: "install", path: "/selected/packages" },
    ],
  }));
  fixture.python.mockResolvedValue({ python: "/independent/python" });
  fixture.dependencies.mockResolvedValue(undefined);
  fixture.configuration.mockImplementation(async (_dir, port, _routes, providerIds) => {
    await writePrivateFileAtomic(
      path.join(directory, "active.json"),
      JSON.stringify({ port, providerIds }),
    );
    await writePrivateFileAtomic(
      path.join(directory, "credentials.json"),
      JSON.stringify({ gatewayToken: "test" }),
    );
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});
async function settled(stage: string) {
  await vi.waitFor(async () => expect((await service.status()).stage).toBe(stage));
  await vi.waitFor(() => expect(fixture.release).toHaveBeenCalled());
}
async function confirmed(action: Extract<ModelGatewayAction, { type: "install" }>) {
  const status = await service.manage({ type: "inspect", port: action.port, paths: action.paths });
  return service.manage({
    ...action,
    paths: status.installation!.paths,
    confirmationId: status.installation!.confirmationId,
  });
}
describe("independent gateway operations", () => {
  it("requires an inspected and confirmed plan before starting installation", async () => {
    await expect(service.manage({ type: "install", port: 4300 })).rejects.toThrow(/确认/);
    expect(fixture.python).not.toHaveBeenCalled();
    expect(fixture.dependencies).not.toHaveBeenCalled();
  });
  it("installs with no provider selection and preserves registered routes on upgrade", async () => {
    await confirmed({ type: "install", port: 4300 });
    await settled("ready");
    expect(fixture.configuration).toHaveBeenLastCalledWith(directory, 4300, [], []);
    const route = {
      id: "other-adapter",
      alias: "other/model",
      model: "model",
      wireApi: "responses",
      baseUrl: "https://other.example/v1",
      apiKey: "key",
    };
    await writePrivateFileAtomic(path.join(directory, "routes.json"), JSON.stringify([route]));
    fixture.release.mockClear();
    await confirmed({ type: "install", port: 4300 });
    await settled("ready");
    expect(fixture.configuration).toHaveBeenLastCalledWith(directory, 4300, [route], []);
  });
  it("retries dependencies after a partial Python installation", async () => {
    fixture.dependencies.mockRejectedValueOnce(new Error("secret-download-output"));
    await confirmed({ type: "install", port: 4300, providerIds: [provider.id] });
    await settled("failed");
    expect((await service.status()).error).not.toContain("secret-download-output");
    fixture.release.mockClear();
    await confirmed({ type: "install", port: 4300, providerIds: [provider.id] });
    await settled("ready");
    expect(fixture.dependencies).toHaveBeenCalledTimes(2);
    expect(fixture.register).toHaveBeenCalledTimes(1);
  });
  it("does not overwrite another installer's state when acquiring the lock fails", async () => {
    await writePrivateFileAtomic(
      path.join(directory, "status.json"),
      JSON.stringify({ stage: "ready", port: 4301, providerIds: [provider.id] }),
    );
    fixture.lock.mockRejectedValueOnce(new Error("busy"));
    await expect(
      confirmed({ type: "install", port: 4302, providerIds: [provider.id] }),
    ).rejects.toThrow("busy");
    expect((await service.status()).port).toBe(4301);
    expect((await service.status()).stage).toBe("ready");
    expect(fixture.python).not.toHaveBeenCalled();
  });
  it("restores the old active port, provider snapshot and running service on update failure", async () => {
    const old = JSON.stringify({ port: 4301, providerIds: ["previous-provider"] });
    await writePrivateFileAtomic(path.join(directory, "active.json"), old);
    await writePrivateFileAtomic(
      path.join(directory, "config.yaml"),
      '{"model_list":[],"previous":true}',
    );
    fixture.running.mockResolvedValue(true);
    const oldRuntime = JSON.stringify({
      interpreter: "/previous/venv/bin/python",
      litellm: "/previous/packages",
    });
    await writePrivateFileAtomic(path.join(directory, "runtime.json"), oldRuntime);
    fixture.configuration.mockImplementationOnce(async () => {
      throw new Error("sensitive-upstream-output");
    });
    await confirmed({ type: "install", port: 4302, providerIds: [provider.id] });
    await settled("failed");
    expect(await readFile(path.join(directory, "active.json"), "utf8")).toBe(old);
    expect(await readFile(path.join(directory, "runtime.json"), "utf8")).toBe(oldRuntime);
    expect(await readFile(path.join(directory, "config.yaml"), "utf8")).toBe(
      '{"model_list":[],"previous":true}',
    );
    expect(await service.status()).toMatchObject({
      port: 4301,
      providerIds: ["previous-provider"],
      running: true,
    });
    expect(fixture.start).toHaveBeenCalledTimes(1);
  });
  it("deduplicates selected providers and blocks competing requests in one service", async () => {
    let resolve!: () => void;
    fixture.dependencies.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    await confirmed({ type: "install", port: 4300, providerIds: [provider.id, provider.id] });
    await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
    await expect(
      confirmed({ type: "install", port: 4302, providerIds: [provider.id] }),
    ).rejects.toThrow(/正在安装/);
    expect(fixture.lock).toHaveBeenCalledTimes(1);
    resolve();
    await settled("ready");
    expect((await service.status()).providerIds).toEqual([provider.id]);
  });
  it("inspection does not acquire locks, install or stop the gateway", async () => {
    const result = await service.manage({ type: "inspect", port: 4300 });
    expect(result.installation?.confirmationId).toBeTruthy();
    expect(fixture.lock).not.toHaveBeenCalled();
    expect(fixture.stop).not.toHaveBeenCalled();
    expect(fixture.python).not.toHaveBeenCalled();
  });
  it("rejects expired confirmation without installation", async () => {
    const status = await service.manage({ type: "inspect", port: 4300 });
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 600001);
    await expect(
      service.manage({
        type: "install",
        port: 4300,
        confirmationId: status.installation!.confirmationId,
      }),
    ).rejects.toThrow(/过期/);
    expect(fixture.lock).not.toHaveBeenCalled();
    expect(fixture.python).not.toHaveBeenCalled();
  });
  it.each(["path", "port"])("invalidates confirmation when the %s changes", async (change) => {
    const status = await service.manage({ type: "inspect", port: 4300 });
    await expect(
      service.manage({
        type: "install",
        port: change === "port" ? 4301 : 4300,
        paths: {
          ...status.installation!.paths,
          ...(change === "path" ? { venv: "/different" } : {}),
        },
        confirmationId: status.installation!.confirmationId,
      }),
    ).rejects.toThrow(/修改/);
    expect(fixture.lock).not.toHaveBeenCalled();
  });
  it("requires renewed confirmation if a previously reusable dependency becomes unavailable", async () => {
    const status = await service.manage({ type: "inspect", port: 4300 });
    fixture.inspect.mockResolvedValueOnce({
      ...status.installation,
      confirmationId: undefined,
      items: [{ component: "python", operation: "download", path: "/selected/python" }],
      canInstall: true,
    });
    await expect(
      service.manage({
        type: "install",
        port: 4300,
        paths: status.installation!.paths,
        confirmationId: status.installation!.confirmationId,
      }),
    ).rejects.toThrow(/环境已变化/);
    expect(fixture.release).toHaveBeenCalledOnce();
    expect(fixture.python).not.toHaveBeenCalled();
    expect(fixture.stop).not.toHaveBeenCalled();
  });
  it("consumes a confirmation once and persists the selected runtime", async () => {
    const status = await service.manage({ type: "inspect", port: 4300 });
    const action = {
      type: "install" as const,
      port: 4300,
      paths: status.installation!.paths,
      confirmationId: status.installation!.confirmationId,
    };
    await service.manage(action);
    await settled("ready");
    await expect(service.manage(action)).rejects.toThrow(/已使用/);
    expect(fixture.python).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(path.join(directory, "runtime.json"), "utf8"))).toEqual({
      ...status.installation!.paths,
      interpreter: "/independent/python",
    });
  });
  it("rolls back staged dependencies before restarting the previous service", async () => {
    await writePrivateFileAtomic(
      path.join(directory, "active.json"),
      JSON.stringify({ port: 4301, providerIds: [] }),
    );
    fixture.running.mockResolvedValue(true);
    const packages = {
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    fixture.dependencies.mockResolvedValueOnce(packages);
    fixture.register.mockRejectedValueOnce(new Error("registration failed"));
    await confirmed({ type: "install", port: 4302 });
    await settled("failed");
    expect(packages.commit).toHaveBeenCalledOnce();
    expect(packages.rollback).toHaveBeenCalledOnce();
    expect(packages.rollback.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.start.mock.invocationCallOrder[0],
    );
    expect(packages.cleanup).toHaveBeenCalledOnce();
    expect(packages.finish).not.toHaveBeenCalled();
    expect((await service.status()).port).toBe(4301);
  });
});
