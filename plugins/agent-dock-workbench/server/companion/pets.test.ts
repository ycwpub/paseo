import { zipSync } from "fflate";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { parsePet, PetStore } from "./pets.js";

function packageBytes(validation?: unknown) {
  const png = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12);
  png.writeUInt32BE(80, 16);
  png.writeUInt32BE(90, 20);
  png[24] = 8;
  png[25] = 6;
  return zipSync({
    "coder/pet.json": Buffer.from(
      JSON.stringify({ id: "coder", displayName: "程序员", spritesheetPath: "sheet.png" }),
    ),
    "coder/sheet.png": png,
    ...(validation ? { "coder/validation.json": Buffer.from(JSON.stringify(validation)) } : {}),
  });
}
test("pet packages validate atlas, reject unsafe paths and persist selection and assets", async () => {
  const bytes = packageBytes();
  expect(parsePet(bytes)).toMatchObject({
    id: "coder",
    name: "程序员",
    columns: 8,
    rows: 9,
    cellWidth: 10,
    cellHeight: 10,
  });
  expect(() => parsePet(zipSync({ "../pet.json": Buffer.from("{}") }))).toThrow("路径");
  expect(() => parsePet(new Uint8Array(25 * 1024 * 1024))).toThrow("过大");
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-pets-"));
  try {
    const store = new PetStore(directory);
    await store.import(Buffer.from(bytes).toString("base64"));
    await store.select("coder");
    const restored = new PetStore(directory);
    expect((await restored.snapshot()).selectedId).toBe("coder");
    expect((await restored.asset("coder")).dataUri).toMatch(/^data:image\/png;base64,/);
    await restored.remove("coder");
    expect((await restored.snapshot()).selectedId).toBe("builtin");
    await expect(restored.asset("coder")).rejects.toThrow("不存在");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
test("pet validation rejects failed packages and reads used cells and WebP atlas dimensions", () => {
  expect(() => parsePet(packageBytes({ ok: false, columns: 8, rows: 9 }))).toThrow("校验");
  expect(
    parsePet(
      packageBytes({
        ok: true,
        columns: 8,
        rows: 9,
        cells: [
          { row: 0, used: true },
          { row: 0, used: true },
        ],
      }),
    ).frameCounts[0],
  ).toBe(2);
  const webp = Buffer.alloc(30);
  webp.write("RIFF");
  webp.writeUInt32LE(22, 4);
  webp.write("WEBPVP8X", 8);
  webp.writeUInt32LE(10, 16);
  webp.writeUIntLE(255, 24, 3);
  webp.writeUIntLE(287, 27, 3);
  const archive = zipSync({
    "pet.json": Buffer.from(
      JSON.stringify({ id: "webp", displayName: "WebP", spritesheetPath: "sheet.webp" }),
    ),
    "sheet.webp": webp,
  });
  expect(parsePet(archive)).toMatchObject({ mime: "image/webp", cellWidth: 32, cellHeight: 32 });
});
