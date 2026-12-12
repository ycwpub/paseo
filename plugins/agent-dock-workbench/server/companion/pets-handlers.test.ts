import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributePetHandlers, PetStore } from "./pets.js";
import { petDataUri, petDownloadRpc, petPreviewRpc } from "../../shared/pets.js";
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-pets-handlers-"));
  directories.push(directory);
  const fetcher = vi.fn<typeof fetch>();
  const store = new PetStore(directory, { fetch: fetcher });
  const handlers = new Map<string, (input: never) => unknown>();
  contributePetHandlers(
    {
      handle: (contract: { name: string }, handler: (input: never) => unknown) =>
        handlers.set(contract.name, handler),
    } as unknown as PluginServerContext,
    store,
  );
  return {
    directory,
    store,
    fetcher,
    call: async (name: string, input: unknown) => handlers.get(name)!(input as never),
  };
}
test("RPC confirmation gates run before network, disk reads and mutations", async () => {
  const { call, fetcher, store } = await fixture();
  await expect(
    call("companion.pet_download", { id: "pixel-coder", confirmed: false }),
  ).rejects.toThrow("确认");
  await expect(
    call("companion.pet_preview", { id: "missing", filePath: "/does-not-exist", confirmed: false }),
  ).rejects.toThrow("确认");
  await expect(
    call("companion.pets", { action: "import", filePath: "/does-not-exist", confirmed: false }),
  ).rejects.toThrow("确认");
  await expect(
    call("companion.pets", { action: "delete", id: "builtin", confirmed: false }),
  ).rejects.toThrow("确认");
  expect(fetcher).not.toHaveBeenCalled();
  expect((await store.snapshot()).pets).toEqual([]);
});
test("local files are bounded regular absolute paths and survive daemon store restart", async () => {
  const { directory, call } = await fixture();
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5rQAAAAASUVORK5CYII=",
    "base64",
  );
  const sheet = Buffer.from(png);
  sheet.writeUInt32BE(80, 16);
  sheet.writeUInt32BE(90, 20);
  const archive = zipSync({
    "pet.json": Buffer.from(
      JSON.stringify({ id: "coder", displayName: "Coder", spritesheetPath: "sheet.png" }),
    ),
    "sheet.png": sheet,
  });
  const file = path.join(directory, "cat.zip"),
    image = path.join(directory, "preview.png"),
    linked = path.join(directory, "link.zip");
  await writeFile(file, archive);
  await writeFile(image, png);
  await symlink(file, linked);
  await expect(
    call("companion.pets", { action: "import", filePath: "relative.zip", confirmed: true }),
  ).rejects.toThrow("绝对");
  await expect(
    call("companion.pets", { action: "import", filePath: linked, confirmed: true }),
  ).rejects.toThrow();
  await call("companion.pets", { action: "import", filePath: file, confirmed: true });
  await call("companion.pet_preview", { id: "coder", filePath: image, confirmed: true });
  const restored = new PetStore(directory);
  expect((await restored.asset("coder", "preview")).dataUri).toBe(
    `data:image/png;base64,${png.toString("base64")}`,
  );
  await expect(
    call("companion.pet_preview", {
      id: "coder",
      imageBase64: png.toString("base64"),
      filePath: image,
      confirmed: true,
    }),
  ).rejects.toThrow();
});
test("client schemas reject remote URLs and extra fields; image URIs permit only bounded raster data", () => {
  expect(() =>
    petDownloadRpc.input.parse({ id: "pixel-coder", url: "https://evil.example", confirmed: true }),
  ).toThrow();
  expect(() =>
    petPreviewRpc.input.parse({ id: "coder", url: "file:///etc/passwd", confirmed: true }),
  ).toThrow();
  for (const value of [
    "https://evil.example/a.png",
    "file:///etc/passwd",
    "data:image/svg+xml;base64,PHN2Zy8+",
    "javascript:alert(1)",
    "data:image/png;base64,",
  ])
    expect(petDataUri(value)).toBeUndefined();
  expect(petDataUri("data:image/png;base64,YQ==")).toBe("data:image/png;base64,YQ==");
});
