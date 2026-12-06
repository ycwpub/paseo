import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { BambooBotCredentialStore } from "./bamboo-bot-credential-store.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

it("serializes credential mutations and reads persisted secrets after restart", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "bamboo-credentials-"));
  homes.push(home);
  const store = new BambooBotCredentialStore(home);
  await Promise.all(
    ["one", "two"].map(
      async (credentialId) =>
        await store.configure({
          credentialId,
          appId: "app",
          appSecret: "secret",
        }),
    ),
  );
  const restored = new BambooBotCredentialStore(home);
  expect(await restored.get("one")).toMatchObject({ appSecret: "secret" });
  expect(await restored.get("two")).toMatchObject({ appSecret: "secret" });
  await restored.delete("one");
  expect(await new BambooBotCredentialStore(home).get("one")).toBeNull();
});

it("does not publish readiness after a corrupt credential file", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "bamboo-credentials-"));
  homes.push(home);
  const store = new BambooBotCredentialStore(home);
  await store.configure({ credentialId: "one", appId: "app", appSecret: "secret" });
  await writeFile(path.join(home, "plugins", "bamboo-troubleshooter-credentials.json"), "{");
  const restored = new BambooBotCredentialStore(home);
  await expect(restored.get("one")).rejects.toThrow();
  await expect(restored.get("one")).rejects.toThrow();
});
