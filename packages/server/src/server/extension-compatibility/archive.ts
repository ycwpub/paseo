import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";
import type { Readable, Writable } from "node:stream";
import { Unzip, UnzipInflate } from "fflate";
import { z } from "zod";

const limit = 8 * 1024 * 1024;
export interface ArchiveFile {
  bytes: Buffer;
  mode: number;
}
interface Header {
  name: string;
  size: number;
  type: string;
  mode: number;
}
type Extract = Writable & {
  on(
    event: "entry",
    listener: (header: Header, stream: Readable, next: () => void) => void,
  ): Extract;
};
const tar = createRequire(import.meta.url)("tar-stream") as { extract(): Extract };

function safeName(name: string, directory = false): string {
  const relative = name.replace(/^\.\//, "").replace(/\/$/, "");
  if (directory && (relative === "" || relative === ".")) return "";
  if (
    relative.length > 256 ||
    /[\\:]/.test(relative) ||
    /\p{Cc}/u.test(relative) ||
    relative.split("/").some((p) => !p || p === "." || p === "..") ||
    relative === "artifact"
  )
    throw new Error("Archive path denied");
  return relative;
}
/** No filesystem effects. Counts all entries, including metadata, before root stripping. */
export async function decodeExtensionArchive(bytes: Buffer): Promise<Map<string, ArchiveFile>> {
  if (bytes.length < 2 || bytes.length > limit) throw new Error("Archive exceeds bounds");
  const files = new Map<string, ArchiveFile>();
  const seen = new Set<string>();
  let total = 0,
    entries = 0;
  const take = (name: string, size: number, directory = false) => {
    if (++entries > 256 || !Number.isSafeInteger(size) || size < 0 || (total += size) > limit)
      throw new Error("Archive exceeds bounds");
    const relative = safeName(name, directory);
    if (seen.has(relative)) throw new Error("Duplicate archive member");
    seen.add(relative);
    return relative;
  };
  if (bytes[0] === 123) {
    const bundle = z
      .object({ format: z.literal(1), files: z.record(z.string(), z.string()) })
      .strict()
      .parse(JSON.parse(bytes.toString("utf8")));
    for (const [name, encoded] of Object.entries(bundle.files)) {
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
        throw new Error("Archive encoding denied");
      const body = Buffer.from(encoded, "base64");
      files.set(take(name, body.length), { bytes: body, mode: 0o600 });
    }
    if (!files.size) throw new Error("Empty archive");
    return files;
  }
  if (bytes.readUInt16LE(0) === 0x4b50) {
    const unzip = new Unzip((file) => {
      const directory = file.name.endsWith("/");
      const name = take(file.name, file.originalSize ?? 0, directory);
      const chunks: Buffer[] = [];
      let size = 0;
      file.ondata = (error, chunk, final) => {
        if (error) throw error;
        size += chunk.length;
        if (size > limit || (file.originalSize !== undefined && size > file.originalSize))
          throw new Error("Archive exceeds bounds");
        chunks.push(Buffer.from(chunk));
        if (final) {
          if (file.originalSize !== undefined && size !== file.originalSize)
            throw new Error("Archive member size changed");
          if (!directory) files.set(name, { bytes: Buffer.concat(chunks), mode: 0o700 });
          else if (size) throw new Error("Archive directory contains data");
        }
      };
      if (file.originalSize === undefined)
        throw new Error("Archive requires declared member sizes");
      file.start();
    });
    unzip.register(UnzipInflate);
    unzip.push(bytes, true);
  } else {
    const raw =
      bytes.readUInt16LE(0) === 0x8b1f
        ? gunzipSync(bytes, { maxOutputLength: limit + 1024 * 1024 })
        : bytes;
    await new Promise<void>((resolve, reject) => {
      const extract = tar.extract();
      extract.on("error", reject);
      extract.on("finish", resolve);
      extract.on("entry", (header, stream, next) => {
        stream.on("error", reject);
        try {
          if (
            !["file", "directory"].includes(header.type) ||
            (header.type === "directory" && header.size)
          )
            throw new Error("Archive links and special files denied");
          const name = take(header.name, header.size, header.type === "directory");
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on("data", (b: Buffer) => {
            size += b.length;
            if (size > header.size) extract.destroy(new Error("Archive member size changed"));
            else chunks.push(b);
          });
          stream.on("end", () => {
            if (header.type === "file")
              files.set(name, {
                bytes: Buffer.concat(chunks),
                mode: header.mode & 0o111 ? 0o700 : 0o600,
              });
            next();
          });
        } catch (error) {
          extract.destroy(error as Error);
        }
      });
      extract.end(raw);
    });
  }
  const manifest = ["persona-extension.json", "persona-plugin.json"].find((name) =>
    files.has(name),
  );
  if (manifest) return files;
  const roots = new Set([...seen].filter(Boolean).map((name) => name.split("/")[0]!));
  if (roots.size !== 1) throw new Error("Persona archive requires a single manifest root");
  const prefix = `${[...roots][0]}/`;
  if (!["persona-extension.json", "persona-plugin.json"].some((name) => files.has(prefix + name)))
    throw new Error("Persona archive manifest missing");
  return new Map([...files].map(([name, file]) => [safeName(name.slice(prefix.length)), file]));
}
