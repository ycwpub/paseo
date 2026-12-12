import { afterEach, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { textRequest, requestUrl, assist, assistPrompt } from "./llm.js";
import { ModelConfig } from "./config.js";
import { ThemeStore, contrast, correctContrast, buildTheme } from "./themes.js";
import { importVsCode, openVsix } from "./vscode.js";
import { exportTrace, redactValue, imageEntries, nativeTraceSource } from "./trace.js";
import { pushUndo, popUndo } from "../../shared/creative.js";
import { renderTraceImage, prepareImageStyle } from "./image.js";
import { contributeCreative } from "./index.js";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import * as creative from "../../shared/creative.js";
import { getEventListeners } from "node:events";

const dirs: string[] = [];
const servers: Server[] = [];
async function directory() {
  const dir = await mkdtemp(path.join(tmpdir(), "creative-test-"));
  dirs.push(dir);
  return dir;
}
async function fixture(handler: Parameters<typeof createServer>[0]) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it.each(["openai-chat", "openai-responses", "anthropic-messages"] as const)(
  "streams %s through real HTTP",
  async (format) => {
    let request: Record<string, unknown> = {};
    let auth = "";
    const baseUrl = await fixture((req, res) => {
      auth = String(req.headers.authorization || req.headers["x-api-key"]);
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        request = JSON.parse(body);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const protocols = {
          "openai-chat": [
            { choices: [{ delta: { content: "你好" } }] },
            { choices: [{ delta: {}, finish_reason: "length" }] },
          ],
          "openai-responses": [
            { type: "response.output_text.delta", delta: "你好" },
            {
              type: "response.incomplete",
              response: {
                status: "incomplete",
                incomplete_details: { reason: "max_output_tokens" },
              },
            },
          ],
          "anthropic-messages": [
            { type: "content_block_delta", delta: { type: "text_delta", text: "你好" } },
            { type: "message_delta", delta: { stop_reason: "max_tokens" } },
            { type: "message_stop" },
          ],
        };
        const bytes = Buffer.from(protocols[format].map(sseEvent).join(""));
        res.write(bytes.subarray(0, 7));
        res.write(bytes.subarray(7, 43));
        res.end(bytes.subarray(43));
      });
    });
    const deltas: string[] = [];
    const result = await textRequest(
      { baseUrl, model: "fixture", apiKey: "hidden-key", format },
      { prompt: "test", systemPrompt: "system" },
      undefined,
      (text) => deltas.push(text),
    );
    expect(result).toMatchObject({ text: "你好", truncated: true });
    expect(deltas.join("")).toBe("你好");
    expect(request.stream).toBe(true);
    expect(auth).toContain("hidden-key");
    expect(requestUrl({ baseUrl: `${baseUrl}/v1/responses`, format: "openai-responses" })).toBe(
      `${baseUrl}/v1/responses`,
    );
  },
);
it("rejects abandoned streams, timeout, abort and sanitizes upstream errors", async () => {
  const baseUrl = await fixture((req, res) => {
    if (req.url?.includes("/slow/")) return;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
  });
  const endpoint = {
    baseUrl,
    model: "x",
    apiKey: "SECRET",
    format: "openai-chat" as const,
    timeoutMs: 30,
  };
  await expect(textRequest(endpoint, { prompt: "x" })).rejects.toThrow("LLM_STREAM_ABANDONED");
  await expect(
    textRequest({ ...endpoint, baseUrl: `${baseUrl}/slow` }, { prompt: "x" }),
  ).rejects.toThrow("LLM_TIMEOUT");
  const controller = new AbortController();
  controller.abort();
  await expect(textRequest(endpoint, { prompt: "x" }, controller.signal)).rejects.toThrow(
    "LLM_ABORTED",
  );
  const bad = await fixture((_, res) => {
    res.writeHead(401);
    res.end("SECRET https://user:password@host/?token=secret");
  });
  await expect(textRequest({ ...endpoint, baseUrl: bad }, { prompt: "x" })).rejects.toThrow(
    /^LLM_UNAUTHORIZED$/,
  );
});
it("reads array text blocks from a non-streaming OpenAI response and bounds response bytes", async () => {
  const baseUrl = await fixture((_, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: [
                { type: "text", text: "first" },
                { type: "text", text: " second" },
              ],
            },
            finish_reason: "stop",
          },
        ],
      }),
    );
  });
  expect(
    (await textRequest({ format: "openai-chat", baseUrl, model: "fixture" }, { prompt: "x" })).text,
  ).toBe("first second");
  const huge = await fixture((_, res) => {
    res.setHeader("content-type", "application/json");
    res.end("x".repeat(2 * 1024 * 1024 + 1));
  });
  await expect(
    textRequest({ format: "openai-chat", baseUrl: huge, model: "fixture" }, { prompt: "x" }),
  ).rejects.toThrow("LLM_REPLY_LIMIT");
});
function sseEvent(event: unknown): string {
  return `data: ${JSON.stringify(event)}\r\n\r\n`;
}

it("discovers real config files, requires explicit adoption and never publishes secrets", async () => {
  const home = await directory();
  await mkdir(path.join(home, ".claude"));
  await mkdir(path.join(home, ".codex"));
  await writeFile(
    path.join(home, ".claude/settings.json"),
    JSON.stringify({
      env: {
        ANTHROPIC_AUTH_TOKEN: "claude-secret",
        ANTHROPIC_MODEL: "sonnet",
        ANTHROPIC_BASE_URL: "https://example.test/v1",
      },
    }),
  );
  await writeFile(
    path.join(home, ".codex/config.toml"),
    'model="codex"\nmodel_provider="proxy"\n[model_providers.proxy]\nbase_url="https://example.test/v1"\nwire_api="responses"\nenv_key="PROXY_KEY"',
  );
  const config = new ModelConfig(path.join(home, "store.json"), {
    home,
    env: { PROXY_KEY: "codex-secret" },
  });
  const state = await config.discover();
  expect(state.candidates).toHaveLength(2);
  expect(state.configured).toBe(false);
  expect(JSON.stringify(state)).not.toContain("secret");
  await config.adopt("codex:config");
  expect((await config.publicState()).model).toBe("codex");
  expect((await config.endpoint()).apiKey).toBe("codex-secret");
  await config.save({ format: "openai-chat", baseUrl: "https://example.test", model: "new" });
  expect((await config.endpoint()).apiKey).toBe("codex-secret");
  expect(JSON.stringify(await config.publicState())).not.toContain("secret");
  expect(await readFile(path.join(home, "store.json"), "utf8")).toContain("codex-secret");
});

it("persists themes, revision events, preferences, export/import, deletes active safely", async () => {
  const dir = await directory();
  const file = path.join(dir, "themes.json");
  const themes = new ThemeStore(file);
  const revisions: number[] = [];
  const stop = themes.subscribe((state) => revisions.push(state.revision));
  const theme = await themes.save({
    name: "试验",
    appearance: "dark",
    colors: { background: "#111111", foreground: "#121212" },
  });
  expect(contrast(theme.colors.foreground, theme.colors.background)).toBeGreaterThanOrEqual(7);
  await themes.preferences({ mode: "dark", darkId: theme.id });
  const packed = await themes.export();
  const next = new ThemeStore(path.join(dir, "next.json"));
  await next.import(packed);
  expect((await next.state()).themes).toHaveLength(1);
  await themes.delete(theme.id);
  expect((await themes.state()).preferences.darkId).toBeUndefined();
  expect(revisions).toEqual([1, 2, 3]);
  stop();
  expect((await new ThemeStore(file).state()).revision).toBe(3);
});

it("patching palette does not get overridden by old semantic tokens", async () => {
  const themes = new ThemeStore(path.join(await directory(), "themes.json"));
  const initial = await themes.save({
    name: "one",
    appearance: "dark",
    colors: { background: "#111111" },
  });
  const updated = await themes.save({
    ...initial,
    colors: { background: "#222222" },
    tokens: undefined,
  });
  expect(updated.colors.background).toBe("#222222");
});

it("renders a real PNG file with escaped text and bounded dimensions", async () => {
  const image = await renderTraceImage(
    [{ id: "1", kind: "assistant_message", text: "<script> /Users/alice/private 10.1.2.3 中文" }],
    { title: "test", width: 640, appearance: "dark", hideSender: false, showFooter: true },
    await directory(),
  );
  const bytes = await readFile(image.path);
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect(image.svg).toContain("&lt;script&gt;");
  expect(image.width).toBe(640);
  expect(image.height).toBeGreaterThan(100);
});

it("imports JSONC includes and VSIX without escaping roots or accepting ZIP bombs", async () => {
  const root = await directory();
  await writeFile(
    path.join(root, "base.json"),
    '{"colors":{"editor.background":"#101010","editor.foreground":"#eeeeee"}}',
  );
  await writeFile(
    path.join(root, "theme.jsonc"),
    '{ // comment\n"name":"Local","include":"base.json","colors":{"button.background":"#8855ff",},}',
  );
  const imported = await importVsCode({ source: path.join(root, "theme.jsonc") });
  expect(imported[0]!.colors.background).toBe("#101010");
  await writeFile(path.join(root, "loop.json"), '{"include":"loop.json"}');
  await expect(importVsCode({ source: path.join(root, "loop.json") })).rejects.toThrow("INCLUDE");
  await symlink(path.join(root, "base.json"), path.join(root, "link.json"));
  const outside = await directory();
  await symlink(path.join(outside, "secret.json"), path.join(root, "escape.json"));
  await writeFile(path.join(outside, "secret.json"), "{}");
  await writeFile(path.join(root, "bad.json"), '{"include":"escape.json"}');
  await expect(importVsCode({ source: path.join(root, "bad.json") })).rejects.toThrow("PATH");
  const zip = zipSync({
    "extension/package.json": strToU8(
      JSON.stringify({
        contributes: { themes: [{ label: "VSIX", uiTheme: "vs-dark", path: "./themes/a.json" }] },
      }),
    ),
    "extension/themes/a.json": strToU8('{"colors":{"editor.background":"#222222"}}'),
  });
  expect((await importVsCode({ fileBase64: Buffer.from(zip).toString("base64") }))[0]!.name).toBe(
    "VSIX",
  );
  expect(() => openVsix(Buffer.from(zipSync({ "../escape": strToU8("x") })))).toThrow("PATH");
  expect(() => openVsix(Buffer.from(zipSync({ bomb: new Uint8Array(11 * 1024 * 1024) })))).toThrow(
    "LIMIT",
  );
});

it("redacts recursively with counts, custom rules, explicit raw and captured pagination", async () => {
  const secret = {
    apiKey: "hidden",
    nested: [{ text: "Bearer abc.def /Users/alice/file 10.2.3.4 https://host/?token=abc" }],
  };
  const result = redactValue(secret, {
    rules: ["tokens", "headers", "urls", "fields"],
    secrets: ["hidden"],
  });
  expect(JSON.stringify(result.value)).not.toContain("hidden");
  expect(result.count).toBeGreaterThan(2);
  expect(redactValue(secret, { rules: [] }).value).toEqual(secret);
  let captured = false;
  const pages: number[] = [];
  const source = {
    async snapshot() {
      captured = true;
      return { agent: { id: "agent", title: "test" }, upperBound: 3, epoch: "epoch" };
    },
    async page(after: number, limit: number) {
      expect(captured).toBe(true);
      pages.push(after);
      return [1, 2, 3, 4]
        .filter((seq) => seq > after)
        .slice(0, limit)
        .map((seq) => ({
          seq,
          timestamp: "now",
          item: {
            type: seq === 1 ? "user_message" : "assistant_message",
            text: seq === 1 ? "actual hidden" : "reply",
            originalText: "original hidden",
            turnId: "turn",
            raw: { apiKey: "hidden" },
            tokens: { input: 2 },
          },
        }));
    },
  };
  const exported = await exportTrace(source, { agentId: "agent", format: "json", pageSize: 2 }, [
    "hidden",
  ]);
  expect(pages).toEqual([0, 2]);
  expect(exported.snapshotMaxSequence).toBe(3);
  expect(exported.content).not.toContain("hidden");
  const data = JSON.parse(exported.content);
  expect(data.events).toHaveLength(3);
  expect(data.events[0].item.originalText).toContain("original");
  const raw = await exportTrace(
    source,
    { agentId: "agent", format: "md", raw: true, confirmRaw: true },
    ["hidden"],
  );
  expect(raw.content).toContain("hidden");
  expect(raw.warning).toContain("敏感");
  await expect(exportTrace(source, { agentId: "agent", raw: true }, [])).rejects.toThrow(
    "RAW_CONFIRM",
  );
});

it("authors image selection/detail with path IP and manual masks; bounded undo", () => {
  const events = [
    { seq: 1, item: { type: "user_message", text: "prompt", turnId: "t" } },
    {
      seq: 2,
      item: { type: "assistant_message", text: "at /Users/alice/key and 192.168.1.1", turnId: "t" },
    },
    { seq: 3, item: { type: "tool_call", text: "tool", turnId: "t" } },
  ];
  const entries = imageEntries(events, {
    selectedIds: ["2"],
    detail: "messages_only",
    maskPaths: true,
    maskIps: true,
  });
  expect(entries).toHaveLength(1);
  expect(entries[0]!.text).not.toContain("alice");
  expect(entries[0]!.text).not.toContain("192.168");
  expect(
    imageEntries(events, { selectedIds: ["2"], detail: "compact", includeActivities: true }),
  ).toHaveLength(2);
  expect(
    imageEntries(events, { selectedIds: ["2"], detail: "expanded", maskedIds: ["2"] })[0]!.text,
  ).toBe("[已遮盖]");
  let undo: string[] = [];
  for (let i = 0; i < 30; i++) undo = pushUndo(undo, String(i));
  expect(undo).toHaveLength(20);
  expect(popUndo(undo)).toEqual({ value: "29", history: undo.slice(0, -1) });
  expect(correctContrast("#777777", ["#777777"], 4.5).ratio).toBeGreaterThanOrEqual(4.5);
});

it("scrubs escaped credentials structurally from public metadata and diagnostics", async () => {
  const config = new ModelConfig(path.join(await directory(), "model.json"), {
    home: await directory(),
    env: {},
  });
  const key = 'secret"\\key';
  await config.save({
    format: "openai-chat",
    model: `contains ${key}`,
    systemPrompt: `line\n${key}`,
    apiKey: key,
    baseUrl: "https://example.test",
  });
  const state = await config.publicState();
  expect(state.model).not.toContain(key);
  expect(state.systemPrompt).not.toContain(key);
  expect(state.apiKeySet).toBe(true);
  expect(await config.secrets()).toEqual([key]);
  await expect(
    config.save({
      format: "openai-chat",
      model: "x",
      apiKey: key,
      baseUrl: `https://name:${encodeURIComponent(key)}@example.test`,
    }),
  ).rejects.toThrow(/^LLM_INVALID_URL$/);
});

it("assist preserves variables, sanitizes fields and rejects catastrophic regex drafts", async () => {
  let response = "```text\n好的，优化 {{order_id}}\n```";
  let request: Record<string, unknown> = {};
  const baseUrl = await fixture((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      request = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({ choices: [{ message: { content: response }, finish_reason: "stop" }] }),
      );
    });
  });
  const endpoint = { format: "openai-chat" as const, baseUrl, model: "fixture" };
  expect(
    (await assist(endpoint, { mode: "prompt_optimize", text: "查询 {{order_id}}" })).text,
  ).toBe("优化 {{order_id}}");
  expect(JSON.stringify(request)).toContain("{{order_id}}");
  response = "遗漏变量";
  await expect(
    assist(endpoint, { mode: "prompt_optimize", text: "查询 {{order_id}}" }),
  ).rejects.toThrow("LLM_VARIABLE_LOST");
  response = '{"pattern":"(a+)+$","flags":"","explanation":"unsafe"}';
  await expect(assist(endpoint, { mode: "regex_generate", text: "example" })).rejects.toThrow(
    "LLM_UNSAFE_REGEX",
  );
  response = '{"pattern":"^P[0-3]$","flags":"i","explanation":"等级"}';
  expect(await assist(endpoint, { mode: "regex_generate", text: "等级" })).toMatchObject({
    pattern: "^P[0-3]$",
    flags: "i",
  });
  response = "/^P[0-3]$/iggi";
  expect(await assist(endpoint, { mode: "regex_generate", text: "等级" })).toMatchObject({
    pattern: "^P[0-3]$",
    flags: "ig",
  });
  response = "# 标题：**“修复加载问题。”**\n附加说明";
  expect((await assist(endpoint, { mode: "title_generate", text: "加载慢" })).text).toBe(
    "修复加载问题",
  );
  expect(
    assistPrompt({ mode: "message_polish", text: "x".repeat(7000), context: { note: "factual" } })
      .prompt,
  ).toContain("中段省略");
});

it("handles native SDK canonical paging, historic retirements and rejects epoch changes", async () => {
  const calls: unknown[] = [];
  let changed = false;
  const paseo = {
    agents: {
      ref: () => ({
        current: () => ({ id: "agent" }),
        timeline: {
          refetch: async (input: {
            direction: string;
            cursor?: { epoch: string; seq: number };
          }) => {
            calls.push(input);
            const after = input.cursor?.seq ?? 0;
            if (input.direction === "tail")
              return { epoch: "epoch", window: { maxSeq: 5 }, entries: [] };
            return {
              epoch: changed ? "changed" : "epoch",
              window: { maxSeq: 6 },
              retirements: after < 3 ? [{ seq: 3, retireFromSeq: 1 }] : [],
              entries: (after < 3 ? [4] : [5, 6]).map((seq) => ({
                seqStart: seq,
                seqEnd: seq,
                timestamp: "now",
                turnId: "turn",
                item: { type: "assistant_message", text: `reply ${seq}` },
                turnMetrics: [{ metric: "input_tokens", value: 9 }],
              })),
            };
          },
        },
      }),
    },
  } as unknown as PaseoApi;
  const exported = await exportTrace(
    nativeTraceSource(paseo, "agent"),
    { agentId: "agent", format: "json", pageSize: 2 },
    [],
  );
  expect(JSON.parse(exported.content).events.map((event: { seq: number }) => event.seq)).toEqual([
    3, 4, 5,
  ]);
  expect(calls).toContainEqual({
    direction: "after",
    cursor: { epoch: "epoch", seq: 4 },
    limit: 2,
    projection: "canonical",
  });
  changed = true;
  await expect(
    exportTrace(nativeTraceSource(paseo, "agent"), { agentId: "agent" }, []),
  ).rejects.toThrow("TRACE_SNAPSHOT_CHANGED");
});

it("stores creative state strictly inside each server dataDirectory", async () => {
  const a = await directory(),
    b = await directory();
  const instance = (dataDirectory: string) => {
    const handlers = new Map<string, (input: unknown, context?: unknown) => Promise<unknown>>();
    const server = {
      dataDirectory,
      handle: (
        contract: { name: string },
        handler: (input: unknown, context?: unknown) => Promise<unknown>,
      ) => handlers.set(contract.name, handler),
    } as unknown as PluginServerContext;
    return { handlers, stop: contributeCreative(server) };
  };
  const first = instance(a),
    second = instance(b);
  try {
    await first.handlers.get(creative.modelSaveRpc.name)!({
      action: "save",
      endpoint: {
        format: "openai-chat",
        baseUrl: "https://example.test",
        model: "first",
        apiKey: "first-secret",
      },
    });
    await first.handlers.get(creative.themeSaveRpc.name)!({ name: "first", appearance: "dark" });
    expect(
      await second.handlers.get(creative.modelStateRpc.name)!({ discover: false }),
    ).toMatchObject({ configured: false });
    expect(await second.handlers.get(creative.themesStateRpc.name)!({})).toMatchObject({
      themes: [],
    });
    expect(await readFile(path.join(a, "creative-model.json"), "utf8")).toContain("first-secret");
    await expect(readFile(path.join(b, "creative-model.json"))).rejects.toThrow();
  } finally {
    first.stop();
    second.stop();
  }
});

it("preserves distinct semantic surfaces and contrast while producing a native host palette", () => {
  const theme = buildTheme({
    name: "语义",
    appearance: "dark",
    tokens: {
      bgCanvas: "#111111",
      bgSurface: "#222222",
      bgElevated: "#333333",
      textPrimary: "#eeeeee",
      success: "#00cc77",
    },
  });
  expect(theme.tokens.bgSurface).toBe("#222222");
  expect(theme.tokens.bgElevated).toBe("#333333");
  expect(theme.tokens.success).toBe("#00cc77");
  expect(contrast(theme.tokens.textPrimary, theme.tokens.bgElevated)).toBeGreaterThanOrEqual(7);
});

it("imports localized VS Code variants and a remote VSIX through real HTTP", async () => {
  const root = await directory();
  const manifest = {
    contributes: { themes: [{ label: "%themeLabel%", uiTheme: "vs", path: "./themes/a.json" }] },
  };
  await mkdir(path.join(root, "themes"));
  await writeFile(path.join(root, "package.json"), JSON.stringify(manifest));
  await writeFile(path.join(root, "package.nls.json"), JSON.stringify({ themeLabel: "本地主题" }));
  await writeFile(
    path.join(root, "themes/a.json"),
    '{"colors":{"panel.background":"#eeeeee","foreground":"#222222","textLink.foreground":"#008877"}}',
  );
  const local = (await importVsCode({ source: root }))[0]!;
  expect(local.name).toBe("本地主题");
  expect(local.appearance).toBe("light");
  expect(local.colors.accent).toBe("#008877");
  const bytes = zipSync({
    "extension/package.json": strToU8(JSON.stringify(manifest)),
    "extension/package.nls.json": strToU8('{"themeLabel":"网络主题"}'),
    "extension/themes/a.json": strToU8(
      '{"colors":{"editor.background":"#eeeeee","editor.foreground":"#222222"}}',
    ),
  });
  const baseUrl = await fixture((_, res) => {
    res.setHeader("content-type", "application/octet-stream");
    res.end(bytes);
  });
  expect((await importVsCode({ source: `${baseUrl}/theme.vsix` }))[0]!.name).toBe("网络主题");
});

it("redacts JSON-encoded raw text without losing token usage numbers", () => {
  const input = {
    raw: JSON.stringify({
      password: 'secret"quoted',
      nested: { apiKey: "other", inputTokens: 200 },
    }),
    usage: { input_tokens: 10, output_tokens: 20 },
  };
  const result = redactValue(input);
  expect(result.value.raw).not.toContain("quoted");
  expect(result.value.raw).not.toContain("other");
  expect(result.value.usage).toEqual(input.usage);
  expect(result.countsByRule.fields).toBe(2);
  expect(redactValue(input, { rules: [] }).value).toEqual(input);
});

it("applies strict credential and configured path IP masks to image titles too", async () => {
  const style = prepareImageStyle(
    { title: "Bearer hidden-secret /Users/alice/private 10.2.3.4", width: 640 },
    { maskPaths: true, maskIps: true },
    ["hidden-secret"],
  );
  const result = await renderTraceImage(
    [{ id: "1", kind: "assistant_message", text: "safe" }],
    style,
    await directory(),
  );
  expect(result.svg).not.toContain("hidden-secret");
  expect(result.svg).not.toContain("alice");
  expect(result.svg).not.toContain("10.2.3.4");
});

it("releases theme subscription listeners when the plugin stops", async () => {
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<void>>();
  const server = {
    dataDirectory: await directory(),
    handle: (
      contract: { name: string },
      handler: (input: unknown, context: unknown) => Promise<void>,
    ) => handlers.set(contract.name, handler),
  } as unknown as PluginServerContext;
  const stop = contributeCreative(server),
    controller = new AbortController(),
    delivered: unknown[] = [];
  let ready: () => void = () => {};
  const pushed = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const stream = handlers.get(creative.themesWatch.name)!(
    {},
    {
      signal: controller.signal,
      push: async (state: unknown) => {
        delivered.push(state);
        ready();
      },
    },
  );
  await pushed;
  expect(delivered).toHaveLength(1);
  stop();
  await stream;
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});
