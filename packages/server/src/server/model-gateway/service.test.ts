import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, stat, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeGatewayConfiguration, gatewayRunner } from "./installer.js";
import { connectionRoute, resolveModelTransport } from "./transport.js";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { arkGatewayRoutes } from "../ark/ark-model-gateway.js";

const provider = ArkConnectionSchema.parse({
  id: "ark-test",
  api_key: "TEST_KEY",
  base_url: "https://example.com/v1",
  endpoint: "custom-model",
  agents: ["codex", "claude"],
});
describe("model gateway", () => {
  it("resolves native transports from the Ark shared /api prefix", async () => {
    const ark = ArkConnectionSchema.parse({
      id: "ark-prefix",
      api_key: "ARK_KEY",
      base_url: "https://ark-cn-beijing.bytedance.net/api",
      endpoint: "ep-model",
      agents: ["codex", "claude"],
    });
    const credential = async () => ({ status: "found" as const, value: "ark-key" });
    await expect(
      resolveModelTransport({ ...ark, wire_api: "responses" }, "codex", { credential }),
    ).resolves.toMatchObject({ baseUrl: "https://ark-cn-beijing.bytedance.net/api/v3" });
    await expect(
      resolveModelTransport({ ...ark, wire_api: "messages" }, "claude", { credential }),
    ).resolves.toMatchObject({ baseUrl: "https://ark-cn-beijing.bytedance.net/api/compatible" });
    expect(() => connectionRoute({ ...ark, wire_api: "messages" }, "claude")).not.toThrow();
    expect(() =>
      connectionRoute(
        { ...ark, base_url: "https://ark-cn-beijing.bytedance.net/api/v3", wire_api: "messages" },
        "claude",
      ),
    ).toThrow("公共前缀");
  });
  it("uses the provider directly only for matching protocols", async () => {
    expect(connectionRoute(provider, "codex")).toBe("direct");
    expect(() => connectionRoute(provider, "claude")).toThrow("协议不匹配");
    const direct = await resolveModelTransport(
      { ...provider, proxy: { mode: "direct", models: { "custom-model": "external-only" } } },
      "codex",
      {
        credential: async () => ({ status: "found", value: "upstream-key" }),
      },
    );
    expect(direct).toEqual({
      baseUrl: provider.base_url,
      token: "upstream-key",
      endpoint: "custom-model",
    });
  });
  it("requires distinct external gateway credentials and preserves IPv6/path", async () => {
    const connection = {
      ...provider,
      proxy: {
        mode: "external" as const,
        base_url: "http://[::1]:4500/api/v1",
        api_key: "PROXY_KEY",
        models: { "custom-model": "alias" },
      },
    };
    const result = await resolveModelTransport(connection, "claude", {
      credential: async (name) => ({ status: "found", value: name }),
    });
    expect(result.token).toBe("PROXY_KEY");
    expect(result.endpoint).toBe("alias");
    expect(result.baseUrl).toBe("http://[::1]:4500/api/v1");
  });
  it("writes independent private configuration for arbitrary providers", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "model-gateway-"));
    await writeGatewayConfiguration(
      directory,
      4500,
      await arkGatewayRoutes(provider, undefined, async () => ({
        status: "found",
        value: "secret-upstream-key",
      })),
    );
    const config = JSON.parse(await readFile(path.join(directory, "config.yaml"), "utf8"));
    expect(config.model_list[0].litellm_params.model).toBe("openai/custom-model");
    expect(JSON.stringify(config)).not.toContain("secret-upstream-key");
    expect((await stat(path.join(directory, "credentials.json"))).mode & 0o777).toBe(0o600);
    expect(gatewayRunner).not.toMatch(/Paseo\.app|\.paseo|node|worker-entrypoint/);
    const result = await resolveModelTransport(
      { ...provider, proxy: { mode: "local", models: { "custom-model": "external-only" } } },
      "claude",
      { directory },
    );
    expect(result.endpoint).toBe("ark-test/custom-model");
    expect(result.token).toMatch(/^sk-/);
    expect(result.baseUrl).toBe("http://127.0.0.1:4500/v1");
    await expect(
      resolveModelTransport(
        { ...provider, id: "ark-missing", proxy: { mode: "local" } },
        "claude",
        { directory },
      ),
    ).rejects.toThrow("尚未接入");
    await writeGatewayConfiguration(
      directory,
      4500,
      await arkGatewayRoutes(
        { ...provider, wire_api: "messages", base_url: "https://example.com/anthropic/v1/" },
        undefined,
        async () => ({ status: "found", value: "test-key" }),
      ),
    );
    const messagesConfig = JSON.parse(await readFile(path.join(directory, "config.yaml"), "utf8"));
    expect(messagesConfig.model_list[0].litellm_params.api_base).toBe(
      "https://example.com/anthropic",
    );
    expect(messagesConfig.model_list[0].litellm_params.model).toBe("anthropic/custom-model");
    await rm(directory, { recursive: true, force: true });
  });
});
