import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../../shared/creative.js";
import { workbenchDirectory } from "../store.js";
import { ModelConfig } from "./config.js";
import { assist, textRequest } from "./llm.js";
import { ThemeStore, buildTheme } from "./themes.js";
import { importVsCode, jsonc } from "./vscode.js";
import {
  nativeTraceSource,
  exportTrace,
  captureTrace,
  imageEntries,
  redactValue,
  listTraceSessions,
  listTraceTurns,
} from "./trace.js";
import { renderTraceImage, prepareImageStyle } from "./image.js";
import { readTaskRequests } from "./task-requests.js";

export function contributeCreative(server: PluginServerContext): () => void {
  const root = workbenchDirectory(server),
    config = new ModelConfig(path.join(root, "creative-model.json")),
    themes = new ThemeStore(path.join(root, "creative-themes.json"));
  const lifetime = new AbortController();
  server.handle(rpc.modelStateRpc, (input) =>
    input.discover ? config.discover() : config.publicState(),
  );
  server.handle(rpc.modelSaveRpc, (input) => {
    if (input.action === "clear") return config.clear();
    if (input.action === "adopt") return config.adopt(input.id);
    return config.save(input.endpoint);
  });
  server.handle(rpc.modelTestRpc, async () => {
    try {
      const result = await textRequest(
        await config.endpoint(),
        { prompt: "只回复：连接成功", maxTokens: 32, timeoutMs: 10000 },
        lifetime.signal,
      );
      return {
        ok: true,
        code: result.truncated ? "LLM_TEST_TRUNCATED" : "LLM_TEST_OK",
        model: result.model,
      };
    } catch (error) {
      return { ok: false, code: safeCode(error) };
    }
  });
  server.handle(rpc.assistStream, async (input, { signal, push }) => {
    try {
      const result = await assist(
        await config.endpoint(),
        input,
        AbortSignal.any([signal, lifetime.signal]),
        (text) => push({ type: "delta", text }),
      );
      await push({ type: "done", result });
    } catch (error) {
      if (!signal.aborted && !lifetime.signal.aborted)
        await push({ type: "error", code: safeCode(error) });
    }
  });
  server.handle(rpc.themesStateRpc, () => themes.state());
  server.handle(rpc.themesWatch, async (_, { push, signal }) => {
    // Subscribe before reading the initial snapshot so a concurrent commit cannot be missed.
    let last = -1,
      queue = Promise.resolve();
    const emit = (state: rpc.ThemesState) => {
      queue = queue.then(async () => {
        if (state.revision > last && !signal.aborted && !lifetime.signal.aborted) {
          await push(state);
          last = state.revision;
        }
        return undefined;
      });
      return queue;
    };
    const remove = themes.subscribe((state) => {
      void emit(state).catch(() => remove());
    });
    signal.addEventListener("abort", remove, { once: true });
    const closed = abortWait([signal, lifetime.signal]);
    try {
      await emit(await themes.state());
      await closed.done;
    } finally {
      remove();
      signal.removeEventListener("abort", remove);
      closed.release();
    }
  });
  server.handle(rpc.themeSaveRpc, (input) => themes.save(input));
  server.handle(rpc.themeDeleteRpc, (input) => themes.delete(input.id));
  server.handle(rpc.themePreferencesRpc, (input) => themes.preferences(input));
  server.handle(rpc.themeExportRpc, async () => ({ content: await themes.export() }));
  server.handle(rpc.themeImportRpc, (input) => themes.import(input.content));
  server.handle(rpc.vscodeImportRpc, async (input) => {
    const imported = await importVsCode(input),
      selected = input.variant
        ? imported.filter((theme) => theme.name === input.variant || theme.id === input.variant)
        : imported;
    if (!selected.length) throw new Error("VSCODE_VARIANT_NOT_FOUND");
    if (!input.previewOnly) for (const theme of selected) await themes.save(theme);
    return selected;
  });
  server.handle(rpc.themeGenerateRpc, async (input) => {
    const result = await textRequest(
      await config.endpoint(),
      {
        prompt: input.prompt,
        systemPrompt: `为Paseo生成克制可读的${input.appearance === "dark" ? "深色" : "浅色"}语义主题。只输出JSON对象：{"name":"名称","description":"说明","appearance":"${input.appearance}","tokens":{${rpc.semanticKeys.map((key) => `"${key}":"#rrggbb"`).join(",")}}}。所有颜色必须为六位十六进制，不加解释。`,
        maxTokens: 4096,
      },
      lifetime.signal,
    );
    if (result.truncated) throw new Error("THEME_GENERATION_TRUNCATED");
    const parsed = jsonc(result.text.trim().replace(/^```(?:json)?\s*([\s\S]*?)```$/, "$1"));
    const theme = buildTheme(
      rpc.themeInputSchema.parse({ ...parsed, appearance: input.appearance, source: "ai" }),
    );
    return input.save ? themes.save(theme) : theme;
  });
  server.handle(rpc.traceSessionsRpc, (input, { paseo }) => listTraceSessions(paseo, input.cursor));
  server.handle(rpc.traceTurnsRpc, async (input, { paseo }) => {
    const result = await listTraceTurns(paseo, input.agentId);
    return redactValue(result, { secrets: await config.secrets() }).value;
  });
  server.handle(rpc.traceExportRpc, async (input, { paseo }) => {
    const result = await exportTrace(
      nativeTraceSource(paseo, input.agentId, () => readTaskRequests(root, input.agentId)),
      input,
      await config.secrets(),
    );
    const directory = path.join(root, "creative-exports"),
      file = path.join(directory, `${randomUUID()}-${result.filename}`);
    await mkdir(directory, { recursive: true });
    await writeFile(file, result.content, { mode: 0o600, flag: "wx" });
    return { ...result, path: file };
  });
  const image = async (
    input: { agentId: string; options: rpc.ImageOptions },
    paseo: Parameters<typeof nativeTraceSource>[0],
  ) => {
    const snapshot = await captureTrace(nativeTraceSource(paseo, input.agentId), 200);
    const redacted = redactValue(snapshot.events, { secrets: await config.secrets() });
    const agent = snapshot.agent as { cwd?: string } | undefined;
    return {
      entries: imageEntries(redacted.value, input.options),
      assetsContext: {
        resourceDirectory: server.resourceDirectory,
        roots: agent?.cwd ? [agent.cwd] : [],
        sourceEntries: imageEntries(redacted.value, {
          ...input.options,
          maskPaths: false,
          maskIps: false,
        }),
      },
      snapshotMaxSequence: snapshot.upperBound,
      warning: "图片始终执行严格密钥脱敏；路径/IP遮盖可配置。公开分享前请复核所有所选内容。",
    };
  };
  server.handle(rpc.traceImageRpc, async (input, { paseo }) => {
    const { assetsContext: _assets, ...result } = await image(input, paseo);
    return result;
  });
  server.handle(rpc.traceImageRenderRpc, async (input, { paseo }) => {
    const prepared = await image(input, paseo),
      style = prepareImageStyle(input.style, input.options, await config.secrets()),
      rendered = await renderTraceImage(
        prepared.entries,
        style,
        path.join(root, "creative-exports"),
        { ...prepared.assetsContext, resourceDirectory: server.resourceDirectory },
      );
    const { svg: _svg, ...result } = rendered;
    return {
      ...result,
      snapshotMaxSequence: prepared.snapshotMaxSequence,
      warning: prepared.warning,
    };
  });
  server.handle(rpc.traceShareRpc, async (input, { paseo }) => {
    if (!input.confirmed) throw new Error("TRACE_SHARE_CONFIRMATION_REQUIRED");
    if (!paseo.shares) throw new Error("TRACE_SHARE_UNAVAILABLE");
    const prepared = await image(input, paseo);
    if (prepared.snapshotMaxSequence !== input.snapshotMaxSequence)
      throw new Error("TRACE_SHARE_PREVIEW_CHANGED");
    const style = prepareImageStyle(input.style, input.options, await config.secrets());
    const rendered = await renderTraceImage(
      prepared.entries,
      style,
      path.join(root, "creative-exports"),
      prepared.assetsContext,
    );
    return paseo.shares.create({
      agentId: input.agentId,
      title: style.title,
      imageBase64: rendered.pngBase64,
      messages: prepared.entries.map((entry) => ({
        role: shareRole(entry.kind),
        text: entry.text,
        timestamp: entry.timestamp ?? "",
      })),
    });
  });
  server.handle(rpc.traceShareDeleteRpc, async (input, { paseo }) => {
    if (!input.confirmed) throw new Error("TRACE_SHARE_CONFIRMATION_REQUIRED");
    if (!paseo.shares) throw new Error("TRACE_SHARE_UNAVAILABLE");
    return { deleted: await paseo.shares.delete({ shareId: input.shareId }) };
  });
  return () => {
    lifetime.abort();
    themes.close();
  };
}
function shareRole(kind: string): "user" | "assistant" | "reasoning" | "tool" | "error" {
  if (kind === "user_message") return "user";
  if (kind === "assistant_message") return "assistant";
  if (kind === "reasoning") return "reasoning";
  if (kind === "error" || kind === "warning") return "error";
  return "tool";
}
function safeCode(error: unknown): string {
  return error instanceof Error && /^(?:LLM|THEME)_[A-Z_]+$/.test(error.message)
    ? error.message
    : "LLM_REQUEST_FAILED";
}

function abortWait(signals: AbortSignal[]) {
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const release = () => {
    for (const signal of signals) signal.removeEventListener("abort", release);
    finish();
  };
  for (const signal of signals) signal.addEventListener("abort", release, { once: true });
  if (signals.some((signal) => signal.aborted)) release();
  return { done, release };
}
