import { expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { zipSync } from "fflate";
import type { Writable } from "node:stream";
import { decodeExtensionArchive } from "./archive.js";

const tar = createRequire(import.meta.url)("tar-stream") as {
  pack(): Writable & {
    entry(header: Record<string, unknown>, bytes?: Buffer): void;
    finalize(): void;
  };
};
export async function tarFixture(entries: Array<{ name: string; body?: string; type?: string }>) {
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  pack.on("data", (b: Buffer) => chunks.push(b));
  const done = new Promise<void>((resolve, reject) => {
    pack.on("end", resolve);
    pack.on("error", reject);
  });
  for (const entry of entries)
    pack.entry(
      {
        name: entry.name,
        type: entry.type ?? "file",
        mode: 0o755,
        linkname: entry.type === "symlink" ? "../outside" : undefined,
      },
      entry.body === undefined ? undefined : Buffer.from(entry.body),
    );
  pack.finalize();
  await done;
  return Buffer.concat(chunks);
}
it("decodes original tar/tgz/zip enclosing-root packages without changing signed bytes", async () => {
  const raw = await tarFixture([
    { name: "example/persona-extension.json", body: "{}" },
    { name: "example/bin/main", body: "native" },
  ]);
  const zip = zipSync({
    "example/persona-extension.json": Buffer.from("{}"),
    "example/bin/main": Buffer.from("native"),
  });
  for (const bytes of [raw, gzipSync(raw), Buffer.from(zip)]) {
    const files = await decodeExtensionArchive(bytes);
    expect([...files.keys()]).toEqual(["persona-extension.json", "bin/main"]);
    expect(files.get("bin/main")?.bytes.toString()).toBe("native");
  }
});
it("rejects traversal, links, duplicate members, unsupported roots and decompression bombs", async () => {
  for (const entries of [
    [{ name: "../escape", body: "bad" }],
    [
      { name: "persona-extension.json", body: "{}" },
      { name: "link", type: "symlink" },
    ],
    [
      { name: "persona-extension.json", body: "{}" },
      { name: "persona-extension.json", body: "{}" },
    ],
    [
      { name: "a/persona-extension.json", body: "{}" },
      { name: "b/main", body: "bad" },
    ],
  ])
    await expect(decodeExtensionArchive(await tarFixture(entries))).rejects.toThrow();
  await expect(decodeExtensionArchive(gzipSync(Buffer.alloc(10 * 1024 * 1024)))).rejects.toThrow();
  const zip = zipSync({
    "persona-extension.json": Buffer.from("{}"),
    huge: Buffer.alloc(9 * 1024 * 1024),
  });
  await expect(decodeExtensionArchive(Buffer.from(zip))).rejects.toThrow(/bounds/);
});
