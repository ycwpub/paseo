import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { loadConfig } from "./config.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test.each([
  [undefined, "mir"],
  ["mojo", "mojo"],
])("uses model API provider %s or the default %s", async (provider, expected) => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "paseo-config-model-api-provider-"));
  roots.push(paseoHome);
  const config = loadConfig(paseoHome, {
    env: {
      PASEO_MODEL_API_CLIENT_TOKEN: "secret-token",
      PASEO_MODEL_API_GRANTS: "gpt-4=gpt-4-real",
      ...(provider ? { PASEO_MODEL_API_PROVIDER: provider } : {}),
    },
  });
  expect(config.modelApi?.provider).toBe(expected);
});
