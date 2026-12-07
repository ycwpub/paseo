import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BambooBotCredentialStore } from "./bamboo-bot-credential-store.js";
import { LarkChannelStore } from "../channels/lark/lark-channel-store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { writePrivateFileAtomic } from "../private-files.js";

describe("credential revision", () => {
  it("keeps legacy revision unknown until an actual credential change", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-legacy-revision-"));
    try {
      await writePrivateFileAtomic(
        path.join(home, "plugins", "bamboo-troubleshooter-credentials.json"),
        JSON.stringify({
          version: 1,
          credentials: [{ credentialId: "c", appId: "app-a", appSecret: "secret-a" }],
        }),
      );
      const store = new BambooBotCredentialStore(home);
      expect((await store.get("c"))?.revision).toBeUndefined();
      expect(
        (await store.configure({ credentialId: "c", appId: "app-a", appSecret: "secret-a" }))
          .revision,
      ).toBeUndefined();
      expect(
        (await store.configure({ credentialId: "c", appId: "app-a", appSecret: "secret-b" }))
          .revision,
      ).toEqual(expect.any(String));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("persists a nonsecret revision, preserves unchanged credentials and rotates actual changes", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-revision-"));
    try {
      const store = new BambooBotCredentialStore(home);
      const first = await store.configure({
        credentialId: "c",
        appId: "app-a",
        appSecret: "secret-a",
      });
      expect(first).toHaveProperty("revision", expect.any(String));
      const unchanged = await store.configure({ credentialId: "c", appId: "app-a" });
      expect(unchanged).toEqual(first);
      const changed = await store.configure({
        credentialId: "c",
        appId: "app-a",
        appSecret: "secret-b",
      });
      expect(changed).not.toHaveProperty("revision", (first as { revision?: string }).revision);
      expect(await new BambooBotCredentialStore(home).get("c")).toEqual(changed);
      const raw = JSON.parse(
        await readFile(
          path.join(home, "plugins", "bamboo-troubleshooter-credentials.json"),
          "utf8",
        ),
      );
      expect(raw.version).toBe(1);
      expect(raw.credentials).toHaveLength(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("versions existing channel credentials only at configure, separately from actor metadata", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-channel-revision-"));
    try {
      const store = new LarkChannelStore({ paseoHome: home, logger: createTestLogger() });
      await store.initialize();
      const first = await store.configure({ appId: "app-a", appSecret: "secret-a" });
      expect(first.config).toHaveProperty("credentialRevision", expect.any(String));
      const same = await store.configure({
        botId: first.id,
        appId: "app-a",
        appSecret: "secret-a",
      });
      expect(same.config).toEqual(first.config);
      const changed = await store.configure({ botId: first.id, appSecret: "secret-b" });
      expect(changed.config).not.toHaveProperty(
        "credentialRevision",
        (first.config as { credentialRevision?: string }).credentialRevision,
      );
      expect(changed.authorizedUsers).toEqual(first.authorizedUsers);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
