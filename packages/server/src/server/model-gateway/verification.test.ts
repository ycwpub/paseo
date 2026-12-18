import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { resolveModelTransport } from "./transport.js";
import { verifyModelConnection } from "./verification.js";
import sharp from "sharp";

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
    fetchMock
      .mockResolvedValueOnce(response(alias))
      .mockResolvedValueOnce(response(model))
      .mockResolvedValueOnce(response(model, 400));
    const proxied = { ...connection, agents: [agent], proxy: { mode: "local" as const } };
    await expect(verifyModelConnection(proxied, "upstream-secret")).resolves.toEqual({
      model,
      source: "response",
      inputModalities: ["text"],
    });
    expect(resolveModelTransport).toHaveBeenCalledWith(proxied, agent);
    expect(fetchMock).toHaveBeenCalledTimes(3);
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
])("reads direct %s identity and probes images on the same upstream", async (wire, route) => {
  fetchMock.mockResolvedValueOnce(response(model)).mockResolvedValueOnce(response(model, 400));
  await expect(
    verifyModelConnection({ ...connection, wire_api: wire }, "upstream-secret"),
  ).resolves.toMatchObject({ model, source: "response" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[0][0]).toBe("https://upstream.example/api/v3/" + route);
  expect(resolveModelTransport).not.toHaveBeenCalled();
});

it.each<[ArkConnection["wire_api"], string]>([
  ["responses", "https://ark-cn-beijing.bytedance.net/api/v3/responses"],
  ["chat_completions", "https://ark-cn-beijing.bytedance.net/api/v3/chat/completions"],
  ["messages", "https://ark-cn-beijing.bytedance.net/api/compatible/v1/messages"],
])("maps the Ark shared /api prefix for %s", async (wire, url) => {
  fetchMock.mockResolvedValueOnce(response(model)).mockResolvedValueOnce(response(model, 400));
  await expect(
    verifyModelConnection(
      {
        ...connection,
        base_url: "https://ark-cn-beijing.bytedance.net/api",
        wire_api: wire,
      },
      "upstream-secret",
    ),
  ).resolves.toMatchObject({ model });
  expect(fetchMock.mock.calls[0][0]).toBe(url);
  expect(fetchMock.mock.calls[1][0]).toBe(url);
});

it("rejects direct Messages against a legacy /api/v3 Ark base URL", async () => {
  await expect(
    verifyModelConnection(
      {
        ...connection,
        base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
        wire_api: "messages",
      },
      "upstream-secret",
    ),
  ).rejects.toThrow("公共前缀");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps external proxy verification on the configured transport", async () => {
  vi.mocked(resolveModelTransport).mockResolvedValue({
    baseUrl: "https://proxy.example/v1",
    token: "external-secret",
    endpoint: "external-model",
  });
  fetchMock
    .mockResolvedValueOnce(response("external-api-model"))
    .mockResolvedValueOnce(response(model, 400));
  await expect(
    verifyModelConnection(
      {
        ...connection,
        proxy: { mode: "external", base_url: "https://proxy.example/v1", api_key: "PROXY_KEY" },
      },
      "upstream-secret",
    ),
  ).resolves.toMatchObject({ model: "external-api-model" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[0][0]).toBe("https://proxy.example/v1/messages");
});

// Decode the actual request image; the expected answer must not be present in the text prompt.
async function imageAnswer(init?: RequestInit) {
  const body = JSON.parse(init!.body as string);
  const content = body.input?.[0]?.content ?? body.messages?.[0]?.content;
  const image = content.find(
    (part: { type: string }) => part.type !== "text" && part.type !== "input_text",
  );
  const base64 = image.source?.data ?? (image.image_url?.url ?? image.image_url).split(",")[1];
  const { data, info } = await sharp(Buffer.from(base64, "base64"))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const colors: Record<string, string> = {
    "255,0,0": "red",
    "0,0,255": "blue",
    "0,128,0": "green",
    "255,255,0": "yellow",
    "255,165,0": "orange",
    "128,0,128": "purple",
    "0,0,0": "black",
    "255,255,255": "white",
  };
  const names = [0, 1, 2, 3].map((index) => {
    const offset =
      (Math.floor(info.height / 2) * info.width + Math.floor(((index + 0.5) * info.width) / 4)) *
      info.channels;
    return colors[Array.from(data.subarray(offset, offset + 3)).join(",")];
  });
  expect(new Set(names).size).toBe(4);
  expect(names).not.toContain(undefined);
  const text = content.find(
    (part: { type: string }) => part.type === "text" || part.type === "input_text",
  );
  expect(text.text.toLowerCase()).not.toContain(names.join(" "));
  return names.join(" ");
}

it.each(["responses", "chat_completions", "messages"] as const)(
  "detects image understanding through %s using the image rather than a capability guess",
  async (wire) => {
    fetchMock.mockResolvedValueOnce(response(model)).mockImplementationOnce(async (_url, init) => {
      const text = await imageAnswer(init);
      if (wire === "responses")
        return Response.json({
          output: [{ type: "message", content: [{ type: "output_text", text }] }],
        });
      if (wire === "messages") return Response.json({ content: [{ type: "text", text }] });
      return Response.json({ choices: [{ message: { content: text } }] });
    });
    await expect(
      verifyModelConnection({ ...connection, wire_api: wire }, "upstream-secret"),
    ).resolves.toMatchObject({ model, inputModalities: ["text", "image"] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(fetchMock.mock.calls[0][0]);
  },
);

it.each(["codex", "traecli", "claude", "opencode"] as const)(
  "detects images on %s local transport while retaining upstream identity",
  async (agent) => {
    fetchMock
      .mockResolvedValueOnce(response(alias))
      .mockResolvedValueOnce(response(model))
      .mockImplementationOnce(async (_url, init) => response(alias, 200, await imageAnswer(init)));
    await expect(
      verifyModelConnection(
        { ...connection, agents: [agent], proxy: { mode: "local" } },
        "upstream-secret",
      ),
    ).resolves.toMatchObject({ model, inputModalities: ["text", "image"] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toBe(fetchMock.mock.calls[0][0]);
    expect(fetchMock.mock.calls[2][1]!.headers).toMatchObject({
      authorization: "Bearer proxy-secret",
    });
  },
);

it("does not advertise image support for a text-only model that ignores the image", async () => {
  fetchMock.mockResolvedValue(response(model));
  await expect(verifyModelConnection(connection, "upstream-secret")).resolves.toMatchObject({
    inputModalities: ["text"],
  });
});
it("leaves enough output budget for reasoning before the visible image answer", async () => {
  fetchMock.mockResolvedValueOnce(response(model)).mockImplementationOnce(async (_url, init) => {
    const budget = JSON.parse(init!.body as string).max_output_tokens;
    return budget >= 1024
      ? response(model, 200, await imageAnswer(init))
      : Response.json({ status: "incomplete", output: [{ type: "reasoning" }] });
  });
  await expect(verifyModelConnection(connection, "upstream-secret")).resolves.toMatchObject({
    inputModalities: ["text", "image"],
  });
});
it("does not accept a hidden reasoning summary as a visible image answer", async () => {
  fetchMock.mockResolvedValueOnce(response(model)).mockImplementationOnce(async (_url, init) =>
    Response.json({
      output: [{ type: "reasoning", summary: [{ text: await imageAnswer(init) }] }],
    }),
  );
  await expect(verifyModelConnection(connection, "upstream-secret")).resolves.toMatchObject({
    inputModalities: ["text"],
  });
});
it.each(["http", "network", "wrong-answer"])(
  "preserves existing modalities when an optional image probe fails with %s",
  async (failure) => {
    fetchMock.mockResolvedValueOnce(response(model));
    if (failure === "network") fetchMock.mockRejectedValueOnce(new Error("upstream-secret"));
    else fetchMock.mockResolvedValueOnce(response(model, failure === "http" ? 400 : 200));
    await expect(
      verifyModelConnection(
        { ...connection, metadata: { inputModalities: ["text", "image", "audio"] } },
        "upstream-secret",
      ),
    ).resolves.toMatchObject({ inputModalities: ["text", "image", "audio"] });
  },
);
