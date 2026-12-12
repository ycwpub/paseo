import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { PaseoApi } from "@getpaseo/client";
import {
  exportTrace,
  imageEntries,
  listTraceSessions,
  listTraceTurns,
  type TraceEvent,
} from "./trace.js";
import { traceOptionsSchema } from "../../shared/creative.js";
import { renderTraceImage } from "./image.js";
import { utf8Base64 } from "../../client/creative-native.js";

const events: TraceEvent[] = [
  { seq: 1, turnId: "first", item: { type: "user_message", text: "Old question" } },
  { seq: 2, turnId: "first", item: { type: "assistant_message", text: "Old reply" } },
  { seq: 3, turnId: "latest", item: { type: "user_message", text: "Latest question" } },
  { seq: 4, turnId: "latest", item: { type: "reasoning", text: "Reason" } },
  { seq: 5, turnId: "latest", item: { type: "assistant_message", text: "Latest reply" } },
];
const source = {
  snapshot: async () => ({ agent: {}, upperBound: 5, epoch: "fixed" }),
  page: async (after: number) => events.filter((event) => event.seq > after),
};
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function directory() {
  const dir = await mkdtemp(path.join(tmpdir(), "creative-export-parity-"));
  dirs.push(dir);
  return dir;
}

it("exports localized English and Chinese Markdown and JSON with explicit scope", async () => {
  const en = await exportTrace(
    source,
    { agentId: "a", scope: "turn", turnId: "latest", lang: "en" },
    [],
  );
  expect(en.content).toContain("# Session Trace");
  expect(en.content).toContain("### 3 · User");
  expect(en.content).toContain("<details><summary>Reasoning");
  expect(en.content).not.toContain("Old question");
  expect(en.warning).toContain("redacted");
  expect(en.gaps.join(" ")).toContain("public timeline");
  const zh = await exportTrace(source, { agentId: "a", lang: "zh" }, []);
  expect(zh.content).toContain("# 会话轨迹");
  const json = JSON.parse(
    (await exportTrace(source, { agentId: "a", lang: "en", format: "json" }, [])).content,
  );
  expect(json.metadata).toMatchObject({ scope: "session", lang: "en" });
  expect(json.events).toHaveLength(5);
  expect(traceOptionsSchema.safeParse({ agentId: "a", scope: "turn" }).success).toBe(false);
  expect(
    traceOptionsSchema.safeParse({ agentId: "a", scope: "session", turnId: "first" }).success,
  ).toBe(false);
  await expect(
    exportTrace(source, { agentId: "a", scope: "turn", turnId: "missing" }, []),
  ).rejects.toThrow("TRACE_TURN_NOT_FOUND");
});

it("anchors images on the latest message turn unless multiple scope or explicit IDs request otherwise", () => {
  expect(imageEntries(events, {}).map((entry) => entry.id)).toEqual(["3", "5"]);
  expect(imageEntries(events, { scope: "reply_only" }).map((entry) => entry.id)).toEqual(["5"]);
  expect(imageEntries(events, { scope: "multiple" }).map((entry) => entry.id)).toEqual([
    "1",
    "2",
    "3",
    "5",
  ]);
  expect(imageEntries(events, { turnId: "first" }).map((entry) => entry.id)).toEqual(["1", "2"]);
  expect(imageEntries(events, { selectedIds: ["2"] }).map((entry) => entry.id)).toEqual(["2"]);
});

it("lists native sessions and turns using only exact public SDK requests", async () => {
  const list = vi.fn(async () => ({
    entries: [{ agent: { id: "a", title: "Actual session" } }],
    pageInfo: {},
  }));
  const refetch = vi.fn(async (options: { direction: string }) => ({
    epoch: "fixed",
    window: { maxSeq: 5 },
    agent: {},
    entries: (options.direction === "tail" ? events.slice(-1) : events).map((event) => ({
      seqStart: event.seq,
      seqEnd: event.seq,
      turnId: event.turnId,
      item: event.item,
    })),
  }));
  const paseo = {
    agents: { list, ref: () => ({ timeline: { refetch }, current: () => ({}) }) },
  } as unknown as PaseoApi;
  expect(await listTraceSessions(paseo)).toMatchObject({
    sessions: [{ agentId: "a", title: "Actual session" }],
  });
  expect(list).toHaveBeenCalledWith({
    sort: [{ key: "created_at", direction: "desc" }],
    page: { limit: 100 },
  });
  expect(await listTraceTurns(paseo, "a")).toMatchObject({
    turns: [{ turnId: "latest" }, { turnId: "first" }],
    snapshotMaxSequence: 5,
  });
  expect(refetch.mock.calls.map(([input]) => input)).toEqual([
    { direction: "tail", limit: 1, projection: "canonical" },
    { direction: "after", cursor: { epoch: "fixed", seq: 0 }, limit: 200, projection: "canonical" },
  ]);
});

it("encodes Unicode downloads without Buffer or a Node client dependency", () => {
  expect(Buffer.from(utf8Base64("轨迹 🧪\nRésumé"), "base64").toString("utf8")).toBe(
    "轨迹 🧪\nRésumé",
  );
});

it("embeds real local and data images and ignores masked files before reading", async () => {
  const dir = await directory();
  const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: "#e01122" } })
    .png()
    .toBuffer();
  const file = path.join(dir, "image.png");
  await writeFile(file, png);
  const raw = imageEntries(
    [
      {
        seq: 1,
        item: {
          type: "assistant_message",
          text: `![local](${file})\n\n![data](data:image/png;base64,${png.toString("base64")})\n\n![masked](${dir}/missing.png)`,
        },
      },
    ],
    { maskPaths: false, maskedBlockKeys: ["1:b2"] },
  );
  const result = await renderTraceImage(raw, { width: 640 }, dir, {
    roots: [dir],
    sourceEntries: raw,
  });
  expect(result.svg.match(/<image /g)).toHaveLength(2);
  expect(result.svg).not.toContain(file);
  expect(result.svg).not.toContain("missing.png");
  expect((await sharp(await readFile(result.path)).metadata()).format).toBe("png");
});

it("rasterizes Mermaid offline with the existing host runtime rather than displaying code", async () => {
  const dir = await directory();
  const entries = imageEntries(
    [
      {
        seq: 1,
        item: {
          type: "assistant_message",
          text: "```mermaid\ngraph TD\n  A[Start] --> B[Finish]\n```",
        },
      },
    ],
    {},
  );
  const result = await renderTraceImage(entries, { width: 640 }, dir);
  expect(result.svg).toContain("data-mermaid=");
  expect(result.svg).toContain("data:image/png;base64,");
  expect(result.svg).not.toContain("graph TD");
}, 30000);

it("renders actual attachment records and linked image thumbnails, retaining path masking", async () => {
  const dir = await directory();
  const file = path.join(dir, "attachment.png");
  await writeFile(
    file,
    await sharp({ create: { width: 16, height: 16, channels: 3, background: "#009911" } })
      .png()
      .toBuffer(),
  );
  const attachmentEvents = [
    {
      seq: 1,
      item: {
        type: "assistant_message",
        text: `[linked](file://${file})`,
        attachments: [{ path: file, mimeType: "image/png", name: "Uploaded image" }],
      },
    },
  ];
  const entries = imageEntries(attachmentEvents, {});
  expect(entries[0]?.text).not.toContain(file);
  const result = await renderTraceImage(entries, { width: 640 }, dir, {
    roots: [dir],
    sourceEntries: imageEntries(attachmentEvents, { maskPaths: false, maskIps: false }),
  });
  expect(result.svg.match(/<image /g)).toHaveLength(2);
  expect(result.svg).not.toContain(file);
});

it("rejects traversal, symlinks, credentialed/private remote URLs, unsafe SVG and oversized assets", async () => {
  const dir = await directory(),
    outside = await directory();
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#000" } })
    .png()
    .toBuffer();
  await writeFile(path.join(outside, "outside.png"), png);
  await symlink(path.join(outside, "outside.png"), path.join(dir, "escape.png"));
  const image = (src: string) =>
    renderTraceImage(
      imageEntries([{ seq: 1, item: { type: "assistant_message", text: `![test](${src})` } }], {
        maskPaths: false,
        maskIps: false,
      }),
      {},
      dir,
      { roots: [dir], sourceEntries: [] },
    );
  await expect(image(path.join(dir, "escape.png"))).rejects.toThrow("IMAGE_SOURCE_OUTSIDE_SESSION");
  await expect(image(path.join(outside, "outside.png"))).rejects.toThrow(
    "IMAGE_SOURCE_OUTSIDE_SESSION",
  );
  await expect(image("https://127.0.0.1/image.png")).rejects.toThrow("IMAGE_SOURCE_UNSAFE");
  await expect(image("https://user:password@example.test/image.png")).rejects.toThrow(
    "IMAGE_SOURCE_UNSAFE",
  );
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>',
  );
  await expect(image(`data:image/svg+xml;base64,${svg.toString("base64")}`)).rejects.toThrow(
    "IMAGE_SVG_UNSAFE",
  );
  const big = path.join(dir, "big.png");
  await writeFile(big, Buffer.alloc(4 * 1024 * 1024 + 1));
  await expect(image(big)).rejects.toThrow("IMAGE_ASSET_LIMIT");
});

it("does not read or render masked attachments and Mermaid blocks", async () => {
  const dir = await directory();
  const maskedEvents = [
    {
      seq: 1,
      item: {
        type: "assistant_message",
        text: "```mermaid\nINVALID PRIVATE DIAGRAM\n```",
        attachments: [{ path: path.join(dir, "missing.png"), mimeType: "image/png" }],
      },
    },
  ];
  const entries = imageEntries(maskedEvents, {
    maskedBlockKeys: ["1:b0", "1:attachment0"],
    maskPaths: false,
  });
  const result = await renderTraceImage(entries, {}, dir, { roots: [dir], sourceEntries: entries });
  expect(result.svg).not.toContain("PRIVATE DIAGRAM");
  expect(result.svg).not.toContain("<image");
  expect(result.svg).not.toContain("missing.png");
});

it("renders a real project QR footer only when requested", async () => {
  const dir = await directory();
  const entries = imageEntries(events, {});
  const result = await renderTraceImage(entries, { width: 640 }, dir);
  expect(result.svg).toContain('data-footer-qr="https://paseo.sh"');
  expect(result.svg).toContain('data-qr-module="true"');
  expect(result.svg).toContain("paseo.sh");
  const hidden = await renderTraceImage(entries, { showFooter: false }, dir);
  expect(hidden.svg).not.toContain("data-footer-qr");
});

it("syntax highlights code with light/dark palettes and keeps unknown and masked code safe", async () => {
  const dir = await directory();
  const codeEvents = [
    {
      seq: 1,
      item: {
        type: "assistant_message",
        text: '```typescript\nconst secret = "<script>&value";\n```\n\n```unrecognized-language\nplain code\n```',
      },
    },
  ];
  const entries = imageEntries(codeEvents, {});
  const light = await renderTraceImage(entries, {}, dir);
  const dark = await renderTraceImage(entries, { appearance: "dark" }, dir);
  expect(light.svg).toContain('data-code-language="typescript"');
  expect(light.svg).toContain('data-syntax-color="true"');
  expect(light.svg).toContain("&lt;script&gt;&amp;value");
  expect(light.svg).toContain('data-code-language="unrecognized-language"');
  expect(light.svg).not.toContain("<script>");
  expect(light.svg).not.toBe(dark.svg);
  const masked = await renderTraceImage(
    imageEntries(codeEvents, { maskedBlockKeys: ["1:b0"] }),
    {},
    dir,
  );
  expect(masked.svg).not.toContain("&lt;script&gt;");
  expect(masked.svg).not.toContain('data-syntax-color="true"');
});

it("embeds source-supported attachment aliases, string records, single attachments, and explicit prompt references", async () => {
  const dir = await directory(),
    file = path.join(dir, "record.png");
  await writeFile(
    file,
    await sharp({ create: { width: 12, height: 8, channels: 3, background: "#019944" } })
      .png()
      .toBuffer(),
  );
  const fixtures = [
    { type: "user_message", text: "Question", attachments: [file] },
    {
      type: "user_message",
      text: "Question",
      attachment: { filePath: file, originalName: "Actual image", contentType: "image/png" },
    },
    {
      type: "user_message",
      text: "Question",
      attachments: [
        { downloadUrl: `file://${file}`, filename: "Actual image", mimeType: "image/png" },
      ],
    },
    { type: "user_message", text: `/file ${file}` },
    { type: "user_message", text: `[图片] ${file}` },
  ];
  for (const item of fixtures) {
    const record = [{ seq: 1, item }];
    const entries = imageEntries(record, {});
    const result = await renderTraceImage(entries, {}, dir, {
      roots: [dir],
      sourceEntries: imageEntries(record, { maskPaths: false }),
    });
    expect(result.svg).toContain("<image");
    expect(result.svg).not.toContain(file);
    const masked = await renderTraceImage(imageEntries(record, { maskedIds: ["1"] }), {}, dir);
    expect(masked.svg).not.toContain("<image");
  }
});
