import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { AvatarPackService, createAvatarPackHandler, selectAvatarTier } from "./packs.js";

test("real packs validate, override builtins, hash exact bytes and refuse stale/traversal files", async () => {
  const root = await mkdtemp(join(tmpdir(), "avatar-packs-"));
  try {
    const builtin = join(root, "builtin");
    const local = join(root, "local");
    const manifest = {
      format: 1,
      id: "fox",
      name: "Fox",
      avatar: { sizes: { small: "face.png" } },
      dot: { states: { idle: { file: "dot.png", fps: 12 } } },
      colors: { accent: "red" },
    };
    for (const dir of [builtin, local]) {
      await mkdir(join(dir, "fox"), { recursive: true });
      await writeFile(join(dir, "fox/persona.json"), JSON.stringify(manifest));
      await writeFile(join(dir, "fox/face.png"), dir === local ? "local" : "builtin");
      await writeFile(join(dir, "fox/dot.png"), "idle");
    }
    const service = new AvatarPackService({ roots: [local, builtin] });
    const [pack] = await service.list();
    const raw = JSON.stringify(manifest);
    const sum = createHash("sha256");
    for (const [name, value] of [
      ["dot.png", "idle"],
      ["face.png", "local"],
      ["persona.json", raw],
    ])
      sum.update(`${name}\0${Buffer.byteLength(value)}\0`).update(value);
    expect(pack.rev).toBe(sum.digest("hex").slice(0, 16));
    expect(pack.manifest).toEqual(manifest);
    expect((await service.file("fox", "face.png", pack.rev)).bytes.toString()).toBe("local");
    expect(service.stateFile(pack, "offline")).toBe("dot.png");
    await expect(service.file("fox", "../face.png")).rejects.toThrow(/INVALID_PATH/);
    await writeFile(join(local, "fox/face.png"), "changed");
    await expect(service.file("fox", "face.png", pack.rev)).rejects.toThrow(/REVISION_CONFLICT/);
    await symlink(join(root, "outside"), join(local, "fox/leak.png"));
    await expect(service.file("fox", "leak.png")).rejects.toThrow(/NOT_FOUND/);
    await writeFile(
      join(local, "fox/persona.json"),
      JSON.stringify({ ...manifest, dot: { states: {} } }),
    );
    expect((await service.list())[0].rev).not.toBe(pack.rev);
    const response = await createAvatarPackHandler(service)(
      new Request("https://hub.test/persona-packs/fox/%2e%2e%2fface.png"),
    );
    expect(response?.status).toBe(400);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("tier source is a trusted parent port, invalid selection falls back; tier revisions ignore other assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "avatar-tiers-"));
  try {
    const dir = join(root, "bird");
    await mkdir(dir);
    const base = {
      format: 1,
      id: "bird",
      name: "Bird",
      avatar: { sizes: { small: "a.png" } },
      dot: { states: { idle: { file: "a.png" } } },
    };
    const source = { kind: "nwverse-board", url: "https://board.test/member" };
    await writeFile(join(dir, "a.png"), "a");
    await writeFile(join(dir, "b.png"), "b");
    await writeFile(join(dir, "default.json"), JSON.stringify(base));
    await writeFile(join(dir, "gold.json"), JSON.stringify({ ...base, name: "Gold" }));
    await writeFile(
      join(dir, "persona.json"),
      JSON.stringify({
        ...base,
        tiers: {
          source,
          default: "base",
          levels: [
            { key: "base", name: "Base", when: { newbie: "trial" }, manifest: "default.json" },
            { key: "gold", name: "Gold", when: { level: 3 }, manifest: "gold.json" },
          ],
        },
      }),
    );
    let key = "gold";
    let reads = 0;
    const service = new AvatarPackService({
      roots: [root],
      tierSource: async (id, input) => {
        expect(id).toBe("bird");
        expect(input).toEqual(source);
        reads++;
        return key;
      },
    });
    const [gold] = await service.list();
    expect(gold.manifest.name).toBe("Gold");
    await writeFile(join(dir, "b.png"), "unused changed");
    expect((await service.list())[0].rev).toBe(gold.rev);
    key = "missing";
    expect((await service.list())[0].manifest.name).toBe("Bird");
    key = "gold";
    await writeFile(join(dir, "gold.json"), "invalid");
    expect((await service.list())[0].manifest.name).toBe("Bird");
    expect(reads).toBe(4);
    await writeFile(join(dir, "a.png"), Buffer.alloc(4 * 1024 * 1024 + 1));
    expect(await service.list()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("manifest/files failures omit packs; hidden assets and reserved IDs cannot be served", async () => {
  const root = await mkdtemp(join(tmpdir(), "avatar-invalid-"));
  try {
    const dir = join(root, "safe");
    await mkdir(dir);
    const base = {
      format: 1,
      id: "safe",
      name: "  Safe  ",
      avatar: { sizes: { small: "a.png" } },
      dot: { states: { idle: { file: "a.png" } } },
    };
    await writeFile(join(dir, "a.png"), "image");
    await writeFile(join(dir, ".secret"), "secret");
    const service = new AvatarPackService({ roots: [root] });
    for (const invalid of [
      { ...base, format: 2 },
      { ...base, id: "other" },
      { ...base, name: " " },
      { ...base, avatar: { sizes: {} } },
      { ...base, avatar: { sizes: { small: "missing" } } },
      { ...base, avatar: { sizes: { small: "../outside" } } },
      { ...base, dot: { states: { idle: { file: "a.png" }, unknown: { file: "a.png" } } } },
    ]) {
      await writeFile(join(dir, "persona.json"), JSON.stringify(invalid));
      expect(await service.list()).toEqual([]);
    }
    await writeFile(join(dir, "persona.json"), JSON.stringify(base));
    expect((await service.list())[0].manifest.name).toBe("  Safe  ");
    await expect(service.file("safe", ".secret")).rejects.toThrow(/INVALID_PATH/);
    await mkdir(join(root, "persona"));
    await writeFile(join(root, "persona/persona.json"), JSON.stringify({ ...base, id: "persona" }));
    await writeFile(join(root, "persona/a.png"), "reserved");
    expect(await service.list()).toHaveLength(1);
    await expect(service.file("persona", "a.png")).rejects.toThrow(/NOT_FOUND/);
    for (let i = 0; i < 5; i++)
      await writeFile(join(dir, `large${i}`), Buffer.alloc(4 * 1024 * 1024));
    expect(await service.list()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("actual Persona board records choose highest supported level or matching newcomer trial", () => {
  const tiers = {
    source: { kind: "nwverse-board" as const, url: "https://board.test" },
    default: "base",
    levels: [
      { key: "base", name: "Base", when: {}, manifest: "base.json" },
      { key: "gold", name: "Gold", when: { level: 3 }, manifest: "gold.json" },
      { key: "trial", name: "Trial", when: { newbie: "pending" }, manifest: "trial.json" },
      { key: "silver", name: "Silver", when: { level: 1 }, manifest: "silver.json" },
    ],
  };
  expect(selectAvatarTier(tiers, { level: 10 })).toBe("gold");
  expect(selectAvatarTier(tiers, { level: 2 })).toBe("silver");
  expect(selectAvatarTier(tiers, { level: 0 })).toBe("base");
  expect(selectAvatarTier(tiers, { level: null, newbie: { status: "pending" } })).toBe("trial");
  expect(selectAvatarTier(tiers, { level: 1, newbie: { status: "pending" } })).toBe("silver");
  expect(selectAvatarTier(tiers, null)).toBe("base");
});
