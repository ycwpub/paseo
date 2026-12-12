import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { PetStore, vettedPetCatalog } from "./pets.js";

test.runIf(process.env.PASEO_PETS_LIVE === "1")(
  "live vetted package download validates, selects, restores and cleans up real assets",
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-pets-live-"));
    try {
      const store = new PetStore(directory);
      const entry = vettedPetCatalog[0];
      const result = await store.download(entry.id);
      expect(result.pets[0].id).toBe(entry.packageId);
      await store.select(entry.packageId);
      const restored = new PetStore(directory);
      expect((await restored.snapshot()).selectedId).toBe(entry.packageId);
      expect((await restored.asset(entry.packageId)).dataUri).toMatch(
        /^data:image\/(png|webp);base64,/,
      );
      await restored.remove(entry.packageId);
      expect(await readdir(path.join(directory, "pets"))).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  90_000,
);
