import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { z } from "zod";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { petSchema, petsStateSchema, petsRpc, petAssetRpc } from "../../shared/companion.js";
import {
  petCatalogEntrySchema,
  petCatalogRpc,
  petDownloadRpc,
  petPreviewRpc,
  type PetCatalogEntry,
} from "../../shared/pets.js";
import { DurableStore } from "../store.js";

const maxArchive = 24 * 1024 * 1024;
const maxImage = 20 * 1024 * 1024;
function inspectImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > maxImage) throw new Error("图片为空或超过 20MB");
  let width = 0;
  let height = 0;
  let mime: "image/png" | "image/webp";
  if (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.readUInt32BE(8) === 13
  ) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
    mime = "image/png";
  } else if (
    bytes.length >= 20 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    mime = "image/webp";
    ({ width, height } = webpSize(bytes));
  } else throw new Error("只支持 PNG 或 WebP 精灵图");
  if (!width || !height || width > 8192 || height > 8192)
    throw new Error("图片尺寸无效，最大 8192 像素");
  return { mime, width, height };
}
export function imageInfo(bytes: Buffer) {
  const { mime, width, height } = inspectImage(bytes);
  if (width % 8 || height % 9) throw new Error("精灵图必须为有效的 8 列 × 9 行，最大 8192 像素");
  return { mime, cellWidth: width / 8, cellHeight: height / 9 };
}
function webpSize(bytes: Buffer) {
  let width = 0;
  let height = 0;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(offset + 4);
    const payload = offset + 8;
    if (payload + size > bytes.length) throw new Error("WebP 数据被截断");
    const kind = bytes.toString("ascii", offset, offset + 4);
    if (kind === "VP8X" && size >= 10) {
      width = bytes.readUIntLE(payload + 4, 3) + 1;
      height = bytes.readUIntLE(payload + 7, 3) + 1;
      break;
    }
    if (kind === "VP8L" && size >= 5 && bytes[payload] === 47) {
      const bits = bytes.readUInt32LE(payload + 1);
      width = (bits & 16383) + 1;
      height = ((bits >>> 14) & 16383) + 1;
      break;
    }
    if (
      kind === "VP8 " &&
      size >= 10 &&
      bytes[payload + 3] === 157 &&
      bytes[payload + 4] === 1 &&
      bytes[payload + 5] === 42
    ) {
      width = bytes.readUInt16LE(payload + 6) & 16383;
      height = bytes.readUInt16LE(payload + 8) & 16383;
      break;
    }
    offset = payload + size + (size & 1);
  }
  return { width, height };
}

const safePath = (name: string) => {
  if (
    !name ||
    name.includes("\0") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    name.split("/").some((part) => part === "..") ||
    /^[A-Za-z]:/.test(name)
  )
    throw new Error("宠物包包含非法路径");
};
function readPreview(files: Record<string, Uint8Array>, root: string, requested?: string) {
  if (requested) safePath(requested);
  const file = requested
    ? path.posix.join(root, requested)
    : ["preview.png", "preview.webp"]
        .map((name) => path.posix.join(root, name))
        .find((name) => files[name]);
  const bytes = file ? files[file] : undefined;
  if (requested && !bytes) throw new Error("预览图片不存在");
  if (!bytes) return undefined;
  const buffer = Buffer.from(bytes);
  return { bytes: buffer, mime: inspectImage(buffer).mime };
}
export function parsePet(archive: Uint8Array) {
  if (archive.length > maxArchive) throw new Error("宠物包过大，最大 24MB");
  let total = 0;
  let entries = 0;
  const names = new Set<string>();
  const files = unzipSync(archive, {
    filter(entry) {
      safePath(entry.name);
      if (names.has(entry.name)) throw new Error("宠物包包含重复路径");
      names.add(entry.name);
      entries++;
      total += entry.originalSize;
      if (entries > 128 || entry.originalSize > maxImage || total > 48 * 1024 * 1024)
        throw new Error("宠物包解压后过大");
      return !entry.name.endsWith("/") && !entry.name.startsWith("__MACOSX/");
    },
  });
  const manifests = Object.keys(files).filter(
    (name) => name === "pet.json" || name.endsWith("/pet.json"),
  );
  if (manifests.length !== 1) throw new Error("宠物包必须包含唯一的 pet.json");
  const manifestPath = manifests[0];
  const manifest = z
    .object({
      id: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,63}$/),
      displayName: z.string().min(1).max(100),
      description: z.string().max(2000).optional(),
      spritesheetPath: z.string().min(1),
      previewPath: z.string().min(1).optional(),
    })
    .parse(JSON.parse(Buffer.from(files[manifestPath]).toString("utf8")));
  if (manifest.id === "builtin") throw new Error("不能覆盖内置宠物");
  safePath(manifest.spritesheetPath);
  const sheetPath = path.posix.join(path.posix.dirname(manifestPath), manifest.spritesheetPath);
  const sheet = files[sheetPath];
  if (!sheet || sheet.length > maxImage) throw new Error("精灵图不存在或过大");
  const bytes = Buffer.from(sheet);
  const info = imageInfo(bytes);
  const preview = readPreview(files, path.posix.dirname(manifestPath), manifest.previewPath);
  let frameCounts = [6, 8, 8, 4, 5, 8, 6, 6, 6];
  const validation = files[path.posix.join(path.posix.dirname(manifestPath), "validation.json")];
  if (validation) {
    const raw = z
      .object({
        columns: z.literal(8).optional(),
        rows: z.literal(9).optional(),
        cellWidth: z.number().optional(),
        cellHeight: z.number().optional(),
        ok: z.boolean().optional(),
        errors: z.array(z.unknown()).optional(),
        frameCounts: z.array(z.number().int().min(1).max(8)).length(9).optional(),
        cells: z
          .array(z.object({ row: z.number().int().min(0).max(8), used: z.boolean().optional() }))
          .optional(),
      })
      .parse(JSON.parse(Buffer.from(validation).toString("utf8")));
    if (raw.ok === false || raw.errors?.length) throw new Error("宠物包素材校验未通过");
    if (raw.cellWidth !== undefined && raw.cellWidth !== info.cellWidth)
      throw new Error("素材校验单元宽度不一致");
    if (raw.cellHeight !== undefined && raw.cellHeight !== info.cellHeight)
      throw new Error("素材校验单元高度不一致");
    frameCounts = raw.frameCounts ?? frameCounts;
    if (!raw.frameCounts && raw.cells) {
      const counts = Array<number>(9).fill(0);
      for (const cell of raw.cells) if (cell.used) counts[cell.row]++;
      frameCounts = frameCounts.map((fallback, row) => counts[row] || fallback);
      if (frameCounts.some((count) => count > 8)) throw new Error("素材校验每行帧数不能超过 8");
    }
  }
  return {
    ...petSchema.parse({
      id: manifest.id,
      name: manifest.displayName,
      description: manifest.description,
      columns: 8,
      rows: 9,
      ...info,
      frameCounts,
    }),
    bytes,
    preview,
  };
}

// Downloaded and SHA-256 vetted on 2026-12-12. Updates require a new review of the package.
export const vettedPetCatalog: readonly PetCatalogEntry[] = [
  {
    id: "pixel-coder",
    packageId: "pixel-coder",
    name: "Pixel Coder",
    bytes: 4453715,
    sha256: "ae95790118f7923ece42edebc20014a4be7ca1a7186cc8efa59c5c1c508abfa3",
  },
  {
    id: "golden-leader",
    packageId: "golden-leader",
    name: "Golden Leader",
    bytes: 3978382,
    sha256: "42f73c268aa0178caa070e7be481ee723cfcf26bb3ef7023c2e46671bfccde12",
  },
  {
    id: "hoop-duck",
    packageId: "silver-hoop-duck",
    name: "Silver Hoop Duck",
    bytes: 4981449,
    sha256: "8c424c8c488960dcc30b297af706f1565a48e0c14c06e1e63e953b51a22d0d47",
  },
  {
    id: "dad-coder",
    packageId: "dad-coder",
    name: "Dad Coder",
    bytes: 4657510,
    sha256: "8d2975321af79dacecbb97a88e64e9c9c5c6258689e4907645e9a52a63e59240",
  },
  {
    id: "happy-pup",
    packageId: "happy-pup",
    name: "Happy Pup",
    bytes: 16424562,
    sha256: "a1fdbc5c8cf0a5469cb0c4bc084fb3cdbc544e240950209acc7887c334e3426f",
  },
  {
    id: "tiny-dino",
    packageId: "tiny-dino",
    name: "Tiny Dino",
    bytes: 3563447,
    sha256: "a8dcd726fce0e2b4b41e7d9739920f079b3a542ed021c62da9287e2b24e696df",
  },
];
function decodeBase64(value: string, limit: number) {
  if (
    !value ||
    value.length > Math.ceil(limit / 3) * 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw new Error("编码无效或过大");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > limit || bytes.toString("base64") !== value) throw new Error("编码无效或过大");
  return bytes;
}
async function sourceBase64(base64: string | undefined, file: string | undefined, limit: number) {
  if (!file) {
    if (!base64) throw new Error("请选择文件");
    return base64;
  }
  if (base64 || !path.isAbsolute(file)) throw new Error("请选择一个绝对文件路径或 Base64 文件");
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error("文件无效或过大");
    const buffer = Buffer.alloc(Math.min(info.size + 1, limit + 1));
    let offset = 0;
    while (offset < buffer.length) {
      const result = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset > info.size || offset > limit) throw new Error("文件在读取时发生变化或过大");
    return buffer.subarray(0, offset).toString("base64");
  } finally {
    await handle.close();
  }
}

export interface PetStoreOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  catalog?: readonly PetCatalogEntry[];
}

export class PetStore {
  readonly store: DurableStore<z.infer<typeof petsStateSchema>>;
  private tail: Promise<void> = Promise.resolve();
  private readonly entries: PetCatalogEntry[];
  private readonly fetcher: (url: string, init: RequestInit) => Promise<Response>;
  constructor(
    readonly directory: string,
    options: PetStoreOptions = {},
  ) {
    this.entries = z.array(petCatalogEntrySchema).parse(options.catalog ?? vettedPetCatalog);
    this.fetcher = options.fetch ?? fetch;
    this.store = new DurableStore(path.join(directory, "pets.json"), petsStateSchema, () => ({
      pets: [],
      selectedId: "builtin",
    }));
  }
  async snapshot() {
    await this.tail;
    return this.store.read();
  }
  catalog() {
    return structuredClone(this.entries);
  }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private assetPath(id: string, version?: string, kind = "spritesheet") {
    const key = createHash("sha256").update(id).digest("hex");
    return path.join(
      this.directory,
      "pets",
      version ? `${key}.${version}.${kind}` : `${key}.asset`,
    );
  }
  private async writeAsset(id: string, bytes: Buffer, kind: string) {
    const version = createHash("sha256").update(bytes).digest("hex");
    const file = this.assetPath(id, version, kind);
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(temporary, bytes, { mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
    return version;
  }
  private async prune(id: string) {
    const pet = (await this.store.read()).pets.find((item) => item.id === id);
    const retained = new Set<string>();
    if (pet) {
      retained.add(path.basename(this.assetPath(id, pet.assetVersion)));
      if (pet.previewVersion)
        retained.add(path.basename(this.assetPath(id, pet.previewVersion, "preview")));
    }
    const directory = path.join(this.directory, "pets");
    const prefix = createHash("sha256").update(id).digest("hex") + ".";
    const files = await readdir(directory).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    });
    await Promise.all(
      files
        .filter((file) => file.startsWith(prefix) && !retained.has(file))
        .map((file) => rm(path.join(directory, file), { force: true })),
    );
  }
  private persist(parsed: ReturnType<typeof parsePet>) {
    return this.exclusive(async () => {
      const { bytes, preview, ...pet } = parsed;
      try {
        const assetVersion = await this.writeAsset(pet.id, bytes, "spritesheet");
        const previewVersion = preview
          ? await this.writeAsset(pet.id, preview.bytes, "preview")
          : undefined;
        await this.store.update((state) => {
          state.pets = [
            ...state.pets.filter((item) => item.id !== pet.id),
            { ...pet, assetVersion, previewVersion, previewMime: preview?.mime },
          ];
        });
      } finally {
        await this.prune(pet.id);
      }
      return this.store.read();
    });
  }
  async import(base64: string) {
    return this.persist(parsePet(decodeBase64(base64, maxArchive)));
  }
  async importPreview(id: string, base64: string) {
    const bytes = decodeBase64(base64, maxImage);
    const { mime } = inspectImage(bytes);
    return this.exclusive(async () => {
      if (!(await this.store.read()).pets.some((item) => item.id === id))
        throw new Error("宠物不存在");
      try {
        const version = await this.writeAsset(id, bytes, "preview");
        await this.store.update((state) => {
          const pet = state.pets.find((item) => item.id === id)!;
          pet.previewVersion = version;
          pet.previewMime = mime;
        });
      } finally {
        await this.prune(id);
      }
      return this.store.read();
    });
  }
  async download(id: string) {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) throw new Error("未审核的远程宠物");
    const url = `https://codexpets.net/api/pets/${entry.id}/download`;
    const signal = AbortSignal.timeout(30_000);
    const response = await this.fetcher(url, { redirect: "error", credentials: "omit", signal });
    if (
      !response.ok ||
      response.redirected ||
      (response.url && response.url !== url) ||
      !response.body
    ) {
      await response.body?.cancel();
      throw new Error("宠物下载失败或发生未批准的重定向");
    }
    const length = Number(response.headers.get("content-length") ?? 0);
    if (!Number.isFinite(length) || length > maxArchive) {
      await response.body.cancel();
      throw new Error("宠物下载过大");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const next = await reader.read();
        if (next.done) break;
        size += next.value.length;
        if (size > maxArchive) throw new Error("宠物下载过大");
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks, size);
    if (size !== entry.bytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
      throw new Error("远程宠物校验和不匹配，需重新审核");
    const parsed = parsePet(bytes);
    if (parsed.id !== entry.packageId) throw new Error("远程宠物包 ID 不匹配");
    return this.persist(parsed);
  }
  async select(id: string) {
    return this.exclusive(async () => {
      await this.store.update((state) => {
        if (id !== "builtin" && !state.pets.some((item) => item.id === id))
          throw new Error("宠物不存在");
        state.selectedId = id;
      });
      return this.store.read();
    });
  }
  async remove(id: string) {
    return this.exclusive(async () => {
      await this.store.update((state) => {
        if (id === "builtin") throw new Error("不能删除内置宠物");
        state.pets = state.pets.filter((item) => item.id !== id);
        if (state.selectedId === id) state.selectedId = "builtin";
      });
      await this.prune(id);
      return this.store.read();
    });
  }
  async asset(id: string, kind: "spritesheet" | "preview" = "spritesheet") {
    return this.exclusive(async () => {
      const pet = (await this.store.read()).pets.find((item) => item.id === id);
      if (!pet) throw new Error("宠物不存在");
      const version = kind === "preview" ? pet.previewVersion : pet.assetVersion;
      const mime = kind === "preview" ? pet.previewMime : pet.mime;
      if (!mime) throw new Error("预览图片不存在");
      const bytes = await readFile(this.assetPath(id, version, kind));
      if (
        bytes.length > maxImage ||
        (version && createHash("sha256").update(bytes).digest("hex") !== version)
      )
        throw new Error("宠物素材损坏");
      return { dataUri: `data:${mime};base64,${bytes.toString("base64")}` };
    });
  }
}

export function contributePetHandlers(server: PluginServerContext, pets: PetStore) {
  server.handle(petsRpc, async (input) => {
    if (input.action === "list") return pets.snapshot();
    if (input.action === "select") return pets.select(input.id);
    if (!input.confirmed) throw new Error("宠物导入或删除必须由用户确认");
    if (input.action === "delete") return pets.remove(input.id);
    return pets.import(await sourceBase64(input.archiveBase64, input.filePath, maxArchive));
  });
  server.handle(petAssetRpc, (input) => pets.asset(input.id, input.kind));
  server.handle(petCatalogRpc, () => pets.catalog());
  server.handle(petDownloadRpc, (input) => {
    if (!input.confirmed) throw new Error("宠物下载必须由用户确认");
    return pets.download(input.id);
  });
  server.handle(petPreviewRpc, async (input) => {
    if (!input.confirmed) throw new Error("预览导入必须由用户确认");
    return pets.importPreview(
      input.id,
      await sourceBase64(input.imageBase64, input.filePath, maxImage),
    );
  });
}
