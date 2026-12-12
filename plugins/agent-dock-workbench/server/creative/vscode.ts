import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import JSON5 from "json5";
import type { z } from "zod";
import { vscodeInputSchema, type CreativeTheme, type Palette } from "../../shared/creative.js";
import { buildTheme } from "./themes.js";

const MAX_ARCHIVE = 50 * 1024 * 1024,
  MAX_ENTRY = 10 * 1024 * 1024,
  MAX_TOTAL = 100 * 1024 * 1024;
export function jsonc(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON5.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("VSCODE_INVALID_JSONC");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("VSCODE_INVALID_JSONC");
  return parsed as Record<string, unknown>;
}
function zipPath(name: string): string {
  const normalized = name.replace(/\\/g, "/");
  if (
    normalized.includes("\0") ||
    /^(?:\/|[a-z]:)/i.test(normalized) ||
    normalized.split("/").includes("..")
  )
    throw new Error("VSIX_PATH_INVALID");
  return path.posix.normalize(normalized).replace(/^\.\//, "");
}
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function openVsix(bytes: Buffer): { entries: string[]; read(name: string): Buffer } {
  if (bytes.length > MAX_ARCHIVE || bytes.length < 22) throw new Error("VSIX_LIMIT");
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (
      bytes.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + bytes.readUInt16LE(i + 20) === bytes.length
    ) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("VSIX_INVALID");
  const count = bytes.readUInt16LE(end + 10),
    directorySize = bytes.readUInt32LE(end + 12),
    start = bytes.readUInt32LE(end + 16);
  if (
    bytes.readUInt16LE(end + 4) ||
    bytes.readUInt16LE(end + 6) ||
    count !== bytes.readUInt16LE(end + 8) ||
    count === 65535 ||
    start + directorySize !== end ||
    count > 10000
  )
    throw new Error("VSIX_INVALID");
  const entries = new Map<string, ZipEntry>();
  let cursor = start,
    total = 0;
  for (let i = 0; i < count; i++) {
    const { name, entry, nextCursor } = centralEntry(bytes, cursor, end, start);
    if (
      entry.size > MAX_ENTRY ||
      (total += entry.size) > MAX_TOTAL ||
      entry.size > Math.max(1024 * 1024, entry.compressed * 1000)
    )
      throw new Error("VSIX_LIMIT");
    if (entries.has(name)) throw new Error("VSIX_INVALID");
    entries.set(name, entry);
    cursor = nextCursor;
  }
  if (cursor !== end) throw new Error("VSIX_INVALID");
  return {
    entries: [...entries.keys()],
    read(name: string) {
      const entry = entries.get(zipPath(name));
      if (!entry) throw new Error("VSIX_ENTRY_NOT_FOUND");
      let data: Buffer;
      try {
        const compressed = bytes.subarray(entry.offset, entry.offset + entry.compressed);
        data =
          entry.method === 0
            ? compressed
            : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY });
      } catch {
        throw new Error("VSIX_INVALID");
      }
      if (data.length !== entry.size || crc32(data) !== entry.crc) throw new Error("VSIX_CHECKSUM");
      return data;
    },
  };
}
interface ZipEntry {
  offset: number;
  compressed: number;
  size: number;
  method: number;
  crc: number;
}
function centralEntry(bytes: Buffer, cursor: number, end: number, start: number) {
  if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50)
    throw new Error("VSIX_INVALID");
  const flags = bytes.readUInt16LE(cursor + 8),
    method = bytes.readUInt16LE(cursor + 10),
    compressed = bytes.readUInt32LE(cursor + 20),
    size = bytes.readUInt32LE(cursor + 24),
    nameLength = bytes.readUInt16LE(cursor + 28),
    extra = bytes.readUInt16LE(cursor + 30),
    comment = bytes.readUInt16LE(cursor + 32),
    offset = bytes.readUInt32LE(cursor + 42);
  const nextCursor = cursor + 46 + nameLength + extra + comment;
  if (
    nextCursor > end ||
    flags & 1 ||
    ![0, 8].includes(method) ||
    ((bytes.readUInt32LE(cursor + 38) >>> 16) & 0xf000) === 0xa000
  )
    throw new Error("VSIX_INVALID");
  const name = zipPath(bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8"));
  if (offset + 30 > start || bytes.readUInt32LE(offset) !== 0x04034b50)
    throw new Error("VSIX_INVALID");
  const localNameLength = bytes.readUInt16LE(offset + 26),
    localExtra = bytes.readUInt16LE(offset + 28),
    dataOffset = offset + 30 + localNameLength + localExtra;
  if (
    dataOffset + compressed > start ||
    zipPath(bytes.subarray(offset + 30, offset + 30 + localNameLength).toString("utf8")) !== name ||
    bytes.readUInt16LE(offset + 8) !== method ||
    bytes.readUInt16LE(offset + 6) !== flags
  )
    throw new Error("VSIX_INVALID");
  return {
    name,
    entry: { offset: dataOffset, compressed, size, method, crc: bytes.readUInt32LE(cursor + 16) },
    nextCursor,
  };
}
type Reader = (name: string) => Promise<Record<string, unknown>>;
async function included(
  name: string,
  read: Reader,
  resolve: (parent: string, relative: string) => string,
  stack: string[] = [],
): Promise<Record<string, unknown>> {
  if (stack.includes(name) || stack.length >= 8) throw new Error("VSCODE_INCLUDE_CYCLE_OR_DEPTH");
  const file = await read(name);
  if (!file.include) return file;
  if (typeof file.include !== "string") throw new Error("VSCODE_INCLUDE_INVALID");
  const parent = await included(resolve(name, file.include), read, resolve, [...stack, name]);
  return {
    ...parent,
    ...file,
    colors: { ...asRecord(parent.colors), ...asRecord(file.colors) },
    tokenColors: [
      ...(Array.isArray(parent.tokenColors) ? parent.tokenColors : []),
      ...(Array.isArray(file.tokenColors) ? file.tokenColors : []),
    ],
  };
}
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
function mapped(file: Record<string, unknown>, label?: string, uiTheme?: string): CreativeTheme {
  const colors = asRecord(file.colors),
    palette: Partial<Palette> = {};
  const keys: Record<string, keyof Palette> = {
    "editor.background": "background",
    "editor.foreground": "foreground",
    "sideBar.background": "sidebar",
    "sideBar.foreground": "mutedForeground",
    "editorWidget.background": "raised",
    "input.background": "control",
    "panel.border": "border",
    "button.background": "accent",
    focusBorder: "ring",
    descriptionForeground: "mutedForeground",
    disabledForeground: "foregroundExtraMuted",
    "list.hoverBackground": "sidebarHover",
    "list.activeSelectionBackground": "sidebarSelected",
    "editor.selectionBackground": "surface3",
    "editor.lineHighlightBackground": "surface4",
  };
  for (const [source, target] of Object.entries(keys))
    if (typeof colors[source] === "string") palette[target] = colors[source];
  const fallback: Partial<Record<keyof Palette, string[]>> = {
    background: ["panel.background", "sideBar.background"],
    foreground: ["foreground", "sideBar.foreground", "input.foreground"],
    sidebar: ["activityBar.background", "titleBar.activeBackground", "panel.background"],
    raised: [
      "sideBarSectionHeader.background",
      "editorGroupHeader.tabsBackground",
      "panel.background",
    ],
    control: ["dropdown.background", "menu.background"],
    accent: [
      "focusBorder",
      "textLink.foreground",
      "activityBarBadge.background",
      "badge.background",
      "terminal.ansiBlue",
    ],
    border: ["editorWidget.border", "input.border", "contrastBorder"],
    mutedForeground: ["descriptionForeground", "sideBar.foreground"],
    surface3: ["list.activeSelectionBackground", "input.background"],
    surface4: ["list.hoverBackground"],
  };
  for (const [target, sources] of Object.entries(fallback))
    if (palette[target as keyof Palette] === undefined) {
      const source = sources.find((colorKey) => typeof colors[colorKey] === "string");
      if (source) palette[target as keyof Palette] = colors[source] as string;
    }
  const foregroundRule = Array.isArray(file.tokenColors)
    ? file.tokenColors.find(
        (rule: unknown) =>
          !asRecord(rule).scope && typeof asRecord(asRecord(rule).settings).foreground === "string",
      )
    : undefined;
  if (!palette.foreground && foregroundRule)
    palette.foreground = String(asRecord(asRecord(foregroundRule).settings).foreground);
  const appearance =
    uiTheme === "vs" || uiTheme === "hc-light" || file.type === "light" ? "light" : "dark";
  return buildTheme({
    name: label ?? (typeof file.name === "string" ? file.name : "VS Code 主题"),
    appearance,
    source: "vscode",
    colors: palette,
  });
}
async function variants(
  manifest: Record<string, unknown>,
  root: string,
  read: Reader,
  resolve: (parent: string, relative: string) => string,
): Promise<CreativeTheme[]> {
  const definitions = asRecord(manifest.contributes).themes;
  if (!Array.isArray(definitions) || definitions.length === 0 || definitions.length > 200)
    throw new Error("VSCODE_NO_THEMES");
  const result: CreativeTheme[] = [];
  let nls: Record<string, unknown> = {};
  try {
    nls = await read(resolve(root, "package.nls.json"));
  } catch {
    /* A localization bundle is optional. */
  }
  for (const definition of definitions) {
    const item = asRecord(definition);
    if (typeof item.path !== "string") throw new Error("VSCODE_PATH_INVALID");
    const file = await included(resolve(root, item.path), read, resolve);
    let label = typeof item.label === "string" ? item.label : undefined;
    if (
      label?.startsWith("%") &&
      label.endsWith("%") &&
      typeof nls[label.slice(1, -1)] === "string"
    )
      label = nls[label.slice(1, -1)] as string;
    result.push(mapped(file, label, typeof item.uiTheme === "string" ? item.uiTheme : undefined));
  }
  return result;
}
async function download(url: string): Promise<Buffer> {
  const parsed = new URL(url);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  )
    throw new Error("VSCODE_URL_INVALID");
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 20000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: "error" });
    if (!response.ok || !response.body) throw new Error("VSCODE_DOWNLOAD_FAILED");
    if (Number(response.headers.get("content-length")) > MAX_ARCHIVE) throw new Error("VSIX_LIMIT");
    reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if ((length += next.value.length) > MAX_ARCHIVE) throw new Error("VSIX_LIMIT");
      chunks.push(Buffer.from(next.value));
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof Error && /^(?:VSIX|VSCODE)_/.test(error.message)) throw error;
    throw new Error("VSCODE_DOWNLOAD_FAILED", { cause: error });
  } finally {
    clearTimeout(timer);
    await reader?.cancel().catch(() => {});
  }
}
export async function importVsCode(
  input: z.input<typeof vscodeInputSchema>,
): Promise<CreativeTheme[]> {
  let archive: Buffer | undefined;
  if (input.jsonText)
    return [
      mapped(
        await included(
          "inline",
          async (name) => {
            if (name !== "inline") throw new Error("VSCODE_INCLUDE_REQUIRES_FILES");
            return jsonc(input.jsonText!);
          },
          () => {
            throw new Error("VSCODE_INCLUDE_REQUIRES_FILES");
          },
        ),
      ),
    ];
  if (input.fileBase64) {
    if (input.fileBase64.length > 70 * 1024 * 1024 || !/^[\w+/]*={0,2}$/.test(input.fileBase64))
      throw new Error("VSIX_INVALID");
    archive = Buffer.from(input.fileBase64, "base64");
  } else if (input.source) {
    let source = input.source;
    const marketplace =
      /^(?:https:\/\/marketplace\.visualstudio\.com\/items\?itemName=)?([\w-]+)\.([\w-]+)$/.exec(
        source,
      );
    if (marketplace)
      source = `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/${marketplace[1]}/vsextensions/${marketplace[2]}/latest/vspackage`;
    if (/^https?:\/\//.test(source)) archive = await download(source);
    else {
      const file = await realpath(source).catch(() => {
          throw new Error("VSCODE_PATH_INVALID");
        }),
        info = await stat(file);
      if (info.size > MAX_ARCHIVE) throw new Error("VSIX_LIMIT");
      if (!info.isDirectory() && /\.vsix$/i.test(file)) archive = await readFile(file);
      else {
        const root = info.isDirectory() ? file : path.dirname(file);
        const resolve = (parent: string, relative: string) => {
          const next = path.resolve(path.dirname(parent), relative);
          if (next !== root && !next.startsWith(`${root}${path.sep}`))
            throw new Error("VSCODE_PATH_INVALID");
          return next;
        };
        const read: Reader = async (name) => {
          const canonical = await realpath(name).catch(() => {
            throw new Error("VSCODE_PATH_INVALID");
          });
          if (canonical !== root && !canonical.startsWith(`${root}${path.sep}`))
            throw new Error("VSCODE_PATH_INVALID");
          if ((await stat(canonical)).size > MAX_ENTRY) throw new Error("VSIX_LIMIT");
          return jsonc(await readFile(canonical, "utf8"));
        };
        if (info.isDirectory()) {
          const manifest = path.join(root, "package.json");
          return variants(await read(manifest), manifest, read, resolve);
        }
        return [mapped(await included(file, read, resolve))];
      }
    }
  }
  if (!archive) throw new Error("VSCODE_SOURCE_REQUIRED");
  if (archive.subarray(0, 2).toString() !== "PK") return [mapped(jsonc(archive.toString("utf8")))];
  const zip = openVsix(archive),
    manifest = zip.entries.includes("extension/package.json")
      ? "extension/package.json"
      : "package.json";
  const resolve = (parent: string, relative: string) => {
    if (/^(?:\/|[a-z]:)/i.test(relative)) throw new Error("VSIX_PATH_INVALID");
    const resolved = path.posix.join(path.posix.dirname(parent), relative.replace(/\\/g, "/"));
    if (manifest.startsWith("extension/") && !resolved.startsWith("extension/"))
      throw new Error("VSIX_PATH_INVALID");
    return zipPath(resolved);
  };
  return variants(
    jsonc(zip.read(manifest).toString("utf8")),
    manifest,
    async (name) => jsonc(zip.read(name).toString("utf8")),
    resolve,
  );
}
