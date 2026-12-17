import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeGatewayConfiguration } from "./installer.js";
import { ModelGatewayService } from "./service.js";
import { writePrivateFileAtomic } from "../private-files.js";
import type { GatewayRoute } from "./routes.js";

let directory: string;
let service: ModelGatewayService;
const route = (id: string, model = id): GatewayRoute => ({
  id,
  alias: "provider/" + model,
  model,
  baseUrl: "https://upstream.example/v1",
  wireApi: "responses",
  apiKey: "private-upstream-key",
});
const json = async (name: string) => JSON.parse(await readFile(path.join(directory, name), "utf8"));
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "gateway-routes-"));
  service = new ModelGatewayService({ directory, userHome: directory });
  vi.spyOn(service.autostart, "running").mockResolvedValue(false);
  vi.spyOn(service.autostart, "start").mockResolvedValue(undefined);
  vi.spyOn(service.autostart, "stop").mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(directory, { force: true, recursive: true });
});
it("writes a usable empty service configuration without any provider credentials", async () => {
  await writeGatewayConfiguration(directory, 4600, []);
  expect((await json("config.yaml")).model_list).toEqual([]);
  expect((await json("credentials.json")).gatewayToken).toMatch(/^sk-/);
  expect((await stat(path.join(directory, "credentials.json"))).mode & 0o777).toBe(0o600);
});
it("registers verified model capabilities for native image requests with reasoning parameters", async () => {
  await writeGatewayConfiguration(directory, 4600, [
    { ...route("visual"), supportsVision: true, supportsReasoning: true },
    { ...route("text"), supportsVision: false, supportsReasoning: false },
    route("unknown"),
  ]);
  const config = await json("config.yaml");
  expect(config.model_list[0].model_info).toEqual({
    mode: "responses",
    supports_vision: true,
    supports_reasoning: true,
  });
  expect(config.model_list[1].model_info).toEqual({
    mode: "responses",
    supports_vision: false,
    supports_reasoning: false,
  });
  expect(config.model_list[2].model_info).toEqual({ mode: "responses" });
  expect(config.litellm_settings.drop_params).toBe(false);
});
it("updates one model without losing another model or the permanent gateway token", async () => {
  await writeGatewayConfiguration(directory, 4600, []);
  const token = (await json("credentials.json")).gatewayToken;
  await service.registerRoutes([route("first"), route("second")]);
  await service.registerRoutes([
    { ...route("first", "renamed"), baseUrl: "https://new.example/v1" },
  ]);
  expect(
    (await json("config.yaml")).model_list.map((entry: { model_name: string }) => entry.model_name),
  ).toEqual(["provider/renamed", "provider/second"]);
  expect((await json("credentials.json")).gatewayToken).toBe(token);
  expect(await readFile(path.join(directory, "config.yaml"), "utf8")).not.toContain(
    "private-upstream-key",
  );
  expect(service.autostart.start).not.toHaveBeenCalled();
});
it("preserves concurrent model registrations with the same configuration lock", async () => {
  await writeGatewayConfiguration(directory, 4600, []);
  await Promise.all([
    service.registerRoutes([route("first")]),
    service.registerRoutes([route("second")]),
  ]);
  expect((await json("active.json")).aliases.sort()).toEqual(["provider/first", "provider/second"]);
});
it("imports legacy routes from the independent snapshot and preserves unrelated routes", async () => {
  await writePrivateFileAtomic(
    path.join(directory, "active.json"),
    JSON.stringify({ port: 4600, providerIds: ["old"] }),
  );
  await writePrivateFileAtomic(
    path.join(directory, "credentials.json"),
    JSON.stringify({ gatewayToken: "permanent", env: { OLD_KEY: "old-secret" } }),
  );
  await writePrivateFileAtomic(
    path.join(directory, "config.yaml"),
    JSON.stringify({
      model_list: [
        {
          model_name: "old/model",
          litellm_params: {
            model: "openai/model",
            api_base: "https://old.example/v1",
            api_key: "os.environ/OLD_KEY",
          },
          model_info: { mode: "responses" },
        },
      ],
    }),
  );
  await service.registerRoutes([route("first")]);
  expect((await json("active.json")).aliases).toEqual(["old/model", "provider/first"]);
  expect((await json("credentials.json")).gatewayToken).toBe("permanent");
  expect(Object.values((await json("credentials.json")).env)).toContain("old-secret");
});
it("restores the exact route configuration and running service after an update fails", async () => {
  await writeGatewayConfiguration(directory, 4600, [route("first")]);
  const names = ["routes.json", "config.yaml", "credentials.json", "active.json", "runner.py"];
  const before = await Promise.all(
    names.map((name) => readFile(path.join(directory, name), "utf8")),
  );
  vi.mocked(service.autostart.running).mockResolvedValue(true);
  vi.mocked(service.autostart.start).mockRejectedValueOnce(new Error("start failed"));
  await expect(service.registerRoutes([route("second")])).rejects.toThrow("接入模型失败");
  expect(
    await Promise.all(names.map((name) => readFile(path.join(directory, name), "utf8"))),
  ).toEqual(before);
  expect(service.autostart.start).toHaveBeenCalledTimes(2);
});
it("rejects conflicting aliases before changing files or stopping the service", async () => {
  await writeGatewayConfiguration(directory, 4600, [route("first")]);
  const before = await readFile(path.join(directory, "config.yaml"), "utf8");
  await expect(
    service.registerRoutes([
      { ...route("second"), alias: "provider/first", apiKey: "different-key" },
    ]),
  ).rejects.toThrow("模型路由名称冲突");
  expect(await readFile(path.join(directory, "config.yaml"), "utf8")).toBe(before);
  expect(service.autostart.stop).not.toHaveBeenCalled();
});
it("requires installing the generic service before registering models", async () => {
  await expect(service.registerRoutes([route("first")])).rejects.toThrow("请先安装模型代理");
});
it("does not restart a running service when the selected route is unchanged", async () => {
  await writeGatewayConfiguration(directory, 4600, [route("first")]);
  vi.mocked(service.autostart.running).mockResolvedValue(true);
  await service.registerRoutes([route("first")]);
  expect(service.autostart.stop).not.toHaveBeenCalled();
  expect(service.autostart.start).not.toHaveBeenCalled();
});

it("reports public model details from routes instead of stale active aliases", async () => {
  await writeGatewayConfiguration(directory, 4600, [route("first"), route("second")]);
  await writePrivateFileAtomic(
    path.join(directory, "active.json"),
    JSON.stringify({ port: 4600, providerIds: [], aliases: ["stale"] }),
  );
  // Status does not need upstream or gateway credentials to describe registered models.
  await rm(path.join(directory, "credentials.json"));
  // The current route snapshot wins over an outdated legacy model list.
  await writePrivateFileAtomic(
    path.join(directory, "config.yaml"),
    JSON.stringify({ model_list: [] }),
  );
  const before = await readFile(path.join(directory, "routes.json"), "utf8");
  const status = await service.status();
  expect(status.routeCount).toBe(2);
  expect(status.models).toEqual(
    ["first", "second"].map((model) => ({
      alias: "provider/" + model,
      model,
      baseUrl: "https://upstream.example/v1",
      wireApi: "responses",
    })),
  );
  expect(JSON.stringify(status)).not.toContain("private-upstream-key");
  expect(JSON.stringify(status)).not.toContain('"apiKey"');
  expect(await readFile(path.join(directory, "routes.json"), "utf8")).toBe(before);
  expect(service.autostart.start).not.toHaveBeenCalled();
  expect(service.autostart.stop).not.toHaveBeenCalled();
});
it("describes legacy models without aliases or any readable credential snapshot", async () => {
  await writePrivateFileAtomic(
    path.join(directory, "active.json"),
    JSON.stringify({ port: 4600, providerIds: ["old"] }),
  );
  const models = [
    { model: "openai/first", mode: "responses", wireApi: "responses" },
    { model: "anthropic/second", mode: "chat", wireApi: "messages" },
    { model: "openai/third", mode: "chat", wireApi: "chat_completions" },
  ];
  const config = JSON.stringify({
    model_list: models.map(({ model, mode }, index) => ({
      model_name: "old/" + index,
      litellm_params: {
        model,
        api_base: "https://legacy.example/v1",
        api_key: "os.environ/PRIVATE_KEY",
      },
      model_info: { mode },
    })),
  });
  await writePrivateFileAtomic(path.join(directory, "config.yaml"), config);
  await writePrivateFileAtomic(path.join(directory, "credentials.json"), "unreadable-secret");
  const status = await service.status();
  expect(status.routeCount).toBe(3);
  expect(status.models).toEqual(
    models.map(({ model, wireApi }, index) => ({
      alias: "old/" + index,
      model: model.replace(/^(openai|anthropic)\//, ""),
      baseUrl: "https://legacy.example/v1",
      wireApi,
    })),
  );
  expect(JSON.stringify(status)).not.toMatch(/PRIVATE_KEY|unreadable-secret/);
  expect(await readFile(path.join(directory, "config.yaml"), "utf8")).toBe(config);
  await expect(stat(path.join(directory, "routes.json"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("distinguishes an installed empty gateway from one with no installation", async () => {
  const absent = await service.status();
  expect(absent.models).toBeUndefined();
  expect(absent.routeCount).toBeUndefined();
  expect(absent.modelsError).toBeUndefined();
  await writeGatewayConfiguration(directory, 4600, []);
  expect(await service.status()).toMatchObject({ models: [], routeCount: 0 });
});
it.each(["{private-secret", "{}", '[{"alias":"missing-fields","apiKey":"secret"}]'])(
  "reports unreadable model snapshots without a stale count or private contents: %s",
  async (contents) => {
    await writeGatewayConfiguration(directory, 4600, [route("first")]);
    await writePrivateFileAtomic(path.join(directory, "routes.json"), contents);
    const status = await service.status();
    expect(status.modelsError).toContain("读取已接入模型失败");
    expect(status.models).toBeUndefined();
    expect(status.routeCount).toBeUndefined();
    expect(JSON.stringify(status)).not.toContain("secret");
    expect(status.port).toBe(4600);
  },
);
it("reports missing installed configuration instead of claiming zero models", async () => {
  await writeGatewayConfiguration(directory, 4600, [route("first")]);
  await rm(path.join(directory, "routes.json"));
  await rm(path.join(directory, "config.yaml"));
  expect(await service.status()).toMatchObject({
    modelsError: expect.stringContaining("读取已接入模型失败"),
  });
});
it("reports malformed legacy model lists and preserves the installation error", async () => {
  await writePrivateFileAtomic(
    path.join(directory, "config.yaml"),
    JSON.stringify({ model_list: [{ api_key: "legacy-secret" }] }),
  );
  await writePrivateFileAtomic(
    path.join(directory, "status.json"),
    JSON.stringify({ stage: "failed", error: "原有安装失败" }),
  );
  const status = await service.status();
  expect(status.modelsError).toContain("读取已接入模型失败");
  expect(status.error).toBe("原有安装失败");
  expect(status.routeCount).toBeUndefined();
  expect(JSON.stringify(status)).not.toContain("legacy-secret");
});
