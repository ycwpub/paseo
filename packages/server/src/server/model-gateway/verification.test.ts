import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { resolveModelTransport } from "./transport.js";
import { verifyModelConnection } from "./verification.js";

vi.mock("./transport.js", async (original) => ({
  ...(await original<typeof import("./transport.js")>()),
  resolveModelTransport: vi.fn(),
}));

const connection: ArkConnection = {
  id: "ark-provider",
  base_url: "https://upstream.example/api/v3/",
  api_key: "UPSTREAM_KEY",
  wire_api: "responses",
  endpoint: "ep-deepseek",
  agents: ["claude"],
  addTerminal: false,
};
const alias = "ark-provider/ep-deepseek";
const model = "deepseek-v4-1-flash-260910";
const fetchMock = vi.fn<typeof fetch>();
function response(modelName: string, status = 200, text = "PASEO_MODEL_CONNECTION_OK") {
  return Response.json({ model: modelName, output_text: text }, { status });
}
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(resolveModelTransport).mockReset().mockResolvedValue({
    baseUrl: "http://127.0.0.1:4000/v1",
    token: "proxy-secret",
    endpoint: alias,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("local proxy model identity", () => {
  it.each<[ArkAgent, string]>([
    ["claude", "messages"],
    ["codex", "responses"],
    ["traecli", "responses"],
    ["opencode", "chat/completions"],
  ])("verifies %s transport but returns the upstream model name", async (agent, route) => {
    fetchMock.mockResolvedValueOnce(response(alias)).mockResolvedValueOnce(response(model));
    const proxied = { ...connection, agents: [agent], proxy: { mode: "local" as const } };
    await expect(verifyModelConnection(proxied, "upstream-secret")).resolves.toEqual({
      model,
      source: "response",
      inputModalities: ["text"],
    });
    expect(resolveModelTransport).toHaveBeenCalledWith(proxied, agent);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [proxyUrl, proxyRequest] = fetchMock.mock.calls[0];
    expect(proxyUrl).toBe("http://127.0.0.1:4000/v1/" + route);
    expect(JSON.parse(proxyRequest!.body as string)).toMatchObject({ model: alias });
    expect(proxyRequest!.headers).toMatchObject({ authorization: "Bearer proxy-secret" });
    const [upstreamUrl, upstreamRequest] = fetchMock.mock.calls[1];
    expect(upstreamUrl).toBe("https://upstream.example/api/v3/responses");
    expect(JSON.parse(upstreamRequest!.body as string)).toMatchObject({
      model: connection.endpoint,
      input: expect.any(String),
    });
    expect(upstreamRequest!.headers).toMatchObject({ authorization: "Bearer upstream-secret" });
  });

  it("does not report success when the local proxy fails", async () => {
    fetchMock.mockResolvedValueOnce(response(alias, 502));
    await expect(
      verifyModelConnection({ ...connection, proxy: { mode: "local" } }, "upstream-secret"),
    ).rejects.toThrow("HTTP 502");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not return a proxy alias when the upstream identity test fails", async () => {
    fetchMock.mockResolvedValueOnce(response(alias)).mockResolvedValueOnce(response(model, 503));
    await expect(
      verifyModelConnection({ ...connection, proxy: { mode: "local" } }, "upstream-secret"),
    ).rejects.toThrow("HTTP 503");
  });
});

it.each<[ArkConnection["wire_api"], string]>([
  ["responses", "responses"],
  ["messages", "messages"],
  ["chat_completions", "chat/completions"],
])("reads direct %s identity with one upstream request", async (wire, route) => {
  fetchMock.mockResolvedValueOnce(response(model));
  await expect(
    verifyModelConnection({ ...connection, wire_api: wire }, "upstream-secret"),
  ).resolves.toMatchObject({ model, source: "response" });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0][0]).toBe("https://upstream.example/api/v3/" + route);
  expect(resolveModelTransport).not.toHaveBeenCalled();
});

it("keeps external proxy verification on the configured transport", async () => {
  vi.mocked(resolveModelTransport).mockResolvedValue({
    baseUrl: "https://proxy.example/v1",
    token: "external-secret",
    endpoint: "external-model",
  });
  fetchMock.mockResolvedValueOnce(response("external-api-model"));
  await expect(
    verifyModelConnection(
      {
        ...connection,
        proxy: { mode: "external", base_url: "https://proxy.example/v1", api_key: "PROXY_KEY" },
      },
      "upstream-secret",
    ),
  ).resolves.toMatchObject({ model: "external-api-model" });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0][0]).toBe("https://proxy.example/v1/messages");
});
