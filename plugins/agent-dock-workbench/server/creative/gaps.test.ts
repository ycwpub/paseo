import { afterEach, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import * as creative from "../../shared/creative.js";
import { contributeCreativeThemes } from "../../client/creative.js";
import { ThemeStore } from "./themes.js";
import { imageBlocks } from "./markdown.js";
import { imageEntries } from "./trace.js";
import { renderTraceImage } from "./image.js";
import { contributeCreative } from "./index.js";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { nativeImageActions } from "../../client/creative-native.js";

const directories: string[] = [];
async function directory() {
  const result = await mkdtemp(path.join(tmpdir(), "creative-gaps-"));
  directories.push(result);
  return result;
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it("gives fenced blocks and individual list items stable mask keys", () => {
  const blocks = imageBlocks(
    "42",
    "# Heading\n\n- visible\n- private\n\n```ts\nconst secret = 1;\n\n// still one block\n```\n\n| A | B |\n| --- | --- |\n| x | y |",
  );
  expect(blocks.map((block) => [block.key, block.type])).toEqual([
    ["42:b0", "heading"],
    ["42:b1:li0", "list"],
    ["42:b1:li1", "list"],
    ["42:b2", "code"],
    ["42:b3", "table"],
  ]);
  expect(blocks[3]?.markdown).toContain("// still one block");
});

it("copies PNG and saves downloads through native UI capabilities, reporting unavailable older hosts", async () => {
  const calls: unknown[] = [];
  const actions = nativeImageActions({
    copyImage: async (base64) => {
      calls.push(base64);
    },
    saveFile: async (file) => {
      calls.push(file);
    },
  });
  await actions.copy("PNG");
  await actions.save({ filename: "trace.png", mimeType: "image/png", base64: "PNG" });
  expect(calls).toEqual(["PNG", { filename: "trace.png", mimeType: "image/png", base64: "PNG" }]);
  const unavailable = nativeImageActions({});
  expect(unavailable.canCopy).toBe(false);
  await expect(unavailable.copy("PNG")).rejects.toThrow("IMAGE_CLIPBOARD_UNAVAILABLE");
});

it("removes masked source text before rich PNG rendering without masking adjacent blocks", async () => {
  const entries = imageEntries(
    [
      {
        seq: 1,
        item: {
          type: "assistant_message",
          text: "# Visible\n\n**Bold** and `code`\n\n- keep\n- PRIVATE_BLOCK\n\n```ts\nconst answer = 42;\n```\n\n| Key | Value |\n| --- | --- |\n| ok | yes |",
        },
      },
    ],
    { maskedBlockKeys: ["1:b2:li1"] },
  );
  expect(entries[0]?.text).not.toContain("PRIVATE_BLOCK");
  const image = await renderTraceImage(entries, { width: 640 }, await directory());
  expect(image.svg).not.toContain("PRIVATE_BLOCK");
  expect(image.svg).toContain("[已遮盖]");
  expect(image.svg).toContain('font-weight="bold"');
  expect(image.svg).toContain('font-family="monospace"');
  expect(image.svg).toContain('data-block-type="table"');
  const metadata = await sharp(await readFile(image.path)).metadata();
  expect(metadata.format).toBe("png");
  expect(metadata.width).toBe(640);
});

it("applies native global preferences only after registration and not on unrelated revisions", async () => {
  const store = new ThemeStore(path.join(await directory(), "themes.json"));
  const theme = await store.save({ name: "Native", appearance: "dark" });
  await store.preferences({ mode: "dark", darkId: theme.id });
  let deliver: (state: creative.ThemesState) => void = () => {};
  const registered = new Set<string>();
  const applied: unknown[] = [];
  const client = {
    addTheme(input: { id: string }) {
      registered.add(input.id);
      return () => {
        registered.delete(input.id);
      };
    },
    subscribe(_contract: unknown, _input: unknown, onEvent: (state: creative.ThemesState) => void) {
      deliver = onEvent;
      return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
    },
    async applyTheme(input: { appearance: string; themeId?: string }) {
      if (input.themeId) expect(registered.has(input.themeId)).toBe(true);
      applied.push(input);
    },
  };
  const stop = contributeCreativeThemes(client as unknown as PluginClientContext);
  deliver(await store.state());
  await Promise.resolve();
  expect(applied).toEqual([{ appearance: "dark", themeId: theme.id }]);
  await store.save({ name: "Unrelated", appearance: "light" });
  deliver(await store.state());
  await Promise.resolve();
  expect(applied).toHaveLength(1);
  await store.preferences({ mode: "light" });
  deliver(await store.state());
  await Promise.resolve();
  expect(applied.at(-1)).toEqual({ appearance: "light" });
  stop();
});

it("follows system appearance with the corresponding palette and releases the listener", async () => {
  const store = new ThemeStore(path.join(await directory(), "system.json"));
  const light = await store.save({ name: "Day", appearance: "light" });
  const dark = await store.save({ name: "Night", appearance: "dark" });
  await store.preferences({ mode: "system", lightId: light.id, darkId: dark.id });
  let deliver: (state: creative.ThemesState) => void = () => {};
  let change: () => void = () => {};
  let scheme: "light" | "dark" = "light";
  let removed = false;
  const applied: unknown[] = [];
  const client = {
    addTheme: () => () => {},
    subscribe(_contract: unknown, _input: unknown, onEvent: typeof deliver) {
      deliver = onEvent;
      return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
    },
    async applyTheme(input: unknown) {
      applied.push(input);
    },
  };
  const stop = contributeCreativeThemes(client as unknown as PluginClientContext, {
    getColorScheme: () => scheme,
    addChangeListener(listener) {
      change = listener;
      return {
        remove: () => {
          removed = true;
        },
      };
    },
  });
  deliver(await store.state());
  await Promise.resolve();
  expect(applied.at(-1)).toEqual({ appearance: "system", themeId: light.id });
  scheme = "dark";
  change();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(applied.at(-1)).toEqual({ appearance: "system", themeId: dark.id });
  stop();
  expect(removed).toBe(true);
  scheme = "light";
  change();
  await Promise.resolve();
  expect(applied).toHaveLength(2);
});

it("requires explicit confirmation and publishes only masked PNG and selected messages through native shares", async () => {
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  const stop = contributeCreative({
    dataDirectory: await directory(),
    handle: (contract, handler) => handlers.set(contract.name, handler),
  } as unknown as PluginServerContext);
  const calls: { imageBase64: string; title: string; messages: { text: string }[] }[] = [];
  const event = {
    seqStart: 1,
    seqEnd: 1,
    item: {
      type: "assistant_message",
      text: "Visible\n\nPRIVATE_BLOCK",
      timestamp: "2026-12-12T00:00:00Z",
    },
  };
  const page = { epoch: "epoch", window: { maxSeq: 1 }, agent: {}, entries: [event] };
  const paseo = {
    agents: { ref: () => ({ timeline: { refetch: async () => page }, current: () => ({}) }) },
    shares: {
      create: async (input: (typeof calls)[number]) => {
        calls.push(input);
        return {
          shareId: `shr_${"a".repeat(32)}`,
          title: input.title,
          createdAt: "2026-12-12T00:00:00Z",
          url: "http://localhost/share",
          imageUrl: "http://localhost/image",
        };
      },
    },
  };
  const input = {
    agentId: "agent",
    snapshotMaxSequence: 1,
    options: { selectedIds: ["1"], maskedBlockKeys: ["1:b1"] },
    style: { title: "Safe title", width: 640 },
    confirmed: false,
  };
  try {
    const handler = handlers.get("creative.trace.share");
    expect(handler).toBeTypeOf("function");
    await expect(handler!(input, { paseo })).rejects.toThrow("TRACE_SHARE_CONFIRMATION_REQUIRED");
    expect(calls).toHaveLength(0);
    await handler!({ ...input, confirmed: true }, { paseo });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]?.messages)).not.toContain("PRIVATE_BLOCK");
    expect(calls[0]?.messages[0]?.text).toContain("[已遮盖]");
    expect(Buffer.from(calls[0]!.imageBase64, "base64").subarray(1, 4).toString()).toBe("PNG");
  } finally {
    stop();
  }
});
