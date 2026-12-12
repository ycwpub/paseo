import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterEach, expect, test, vi } from "vitest";
import { parsePet, PetStore } from "./pets.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
function png(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
}
function pack(preview = png(25, 31), previewPath = "preview.png") {
  return zipSync({
    "coder/pet.json": Buffer.from(
      JSON.stringify({
        id: "coder",
        displayName: "Coder",
        spritesheetPath: "sheet.png",
        previewPath,
      }),
    ),
    "coder/sheet.png": png(80, 90),
    [`coder/${previewPath}`]: preview,
  });
}
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-pet-assets-"));
  directories.push(directory);
  return { directory, store: new PetStore(directory) };
}

test("package previews and separately imported previews survive restart and deletion", async () => {
  const { directory, store } = await fixture();
  const bytes = pack();
  expect(parsePet(bytes).preview?.bytes).toEqual(png(25, 31));
  await store.import(Buffer.from(bytes).toString("base64"));
  expect((await store.asset("coder", "preview")).dataUri).toBe(
    `data:image/png;base64,${png(25, 31).toString("base64")}`,
  );
  await store.importPreview("coder", png(32, 36).toString("base64"));
  const restored = new PetStore(directory);
  expect((await restored.snapshot()).pets[0].previewMime).toBe("image/png");
  expect((await restored.asset("coder", "preview")).dataUri).toContain(
    png(32, 36).toString("base64"),
  );
  await restored.select("coder");
  await restored.remove("coder");
  expect((await restored.snapshot()).selectedId).toBe("builtin");
  expect(await readdir(path.join(directory, "pets"))).toEqual([]);
});

test("preview validation rejects active content, unsafe paths and unknown pets without changing stored assets", async () => {
  const { store } = await fixture();
  await store.import(Buffer.from(pack()).toString("base64"));
  const before = await store.asset("coder", "preview");
  await expect(
    store.importPreview("coder", Buffer.from("<svg/>").toString("base64")),
  ).rejects.toThrow();
  await expect(store.importPreview("builtin", png(32, 36).toString("base64"))).rejects.toThrow();
  await expect(store.importPreview("missing", png(32, 36).toString("base64"))).rejects.toThrow();
  expect(() => parsePet(pack(png(32, 36), "../preview.png"))).toThrow();
  expect(() => parsePet(pack(png(9000, 1)))).toThrow();
  expect(await store.asset("coder", "preview")).toEqual(before);
});

test("only pinned catalog IDs download, validate and persist with no arbitrary client URL", async () => {
  const { directory } = await fixture();
  const bytes = Buffer.from(pack());
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(bytes));
  const catalog = [
    {
      id: "coder",
      packageId: "coder",
      name: "Coder",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    },
  ];
  const store = new PetStore(directory, { fetch: fetcher, catalog });
  await expect(store.download("https://localhost/secret")).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await store.download("coder");
  expect(fetcher).toHaveBeenCalledWith(
    "https://codexpets.net/api/pets/coder/download",
    expect.objectContaining({ redirect: "error", credentials: "omit" }),
  );
  expect((await new PetStore(directory).snapshot()).pets[0].id).toBe("coder");
  expect((await store.asset("coder", "preview")).dataUri).toMatch(/^data:image\/png;/);
});

test("remote redirects, oversized streams, checksum changes and package ID mismatches fail closed", async () => {
  const { directory } = await fixture();
  const bytes = Buffer.from(pack());
  const fetcher = vi.fn<typeof fetch>();
  const entry = {
    id: "coder",
    packageId: "coder",
    name: "Coder",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
  const store = new PetStore(directory, { fetch: fetcher, catalog: [entry] });
  fetcher.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } }),
  );
  await expect(store.download("coder")).rejects.toThrow();
  fetcher.mockResolvedValueOnce(
    new Response(bytes, { headers: { "content-length": String(25 * 1024 * 1024) } }),
  );
  await expect(store.download("coder")).rejects.toThrow();
  fetcher.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(25 * 1024 * 1024));
          controller.close();
        },
      }),
    ),
  );
  await expect(store.download("coder")).rejects.toThrow();
  fetcher.mockResolvedValueOnce(new Response(Buffer.from("tampered")));
  await expect(store.download("coder")).rejects.toThrow();
  fetcher.mockResolvedValueOnce(new Response(bytes));
  const mismatch = new PetStore(directory, {
    fetch: fetcher,
    catalog: [{ ...entry, packageId: "other" }],
  });
  await expect(mismatch.download("coder")).rejects.toThrow();
  expect((await store.snapshot()).pets).toEqual([]);
});

test("concurrent replacement and preview updates leave one complete pet without temporary assets", async () => {
  const { directory, store } = await fixture();
  await store.import(Buffer.from(pack()).toString("base64"));
  await Promise.all([
    store.import(Buffer.from(pack(png(44, 45))).toString("base64")),
    store.importPreview("coder", png(46, 47).toString("base64")),
  ]);
  expect((await store.asset("coder", "preview")).dataUri).toContain(png(46, 47).toString("base64"));
  expect((await store.snapshot()).pets).toHaveLength(1);
  expect(await readdir(path.join(directory, "pets"))).toHaveLength(2);
});
