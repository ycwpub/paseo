import { AsyncQueue, pathExists } from "./async-io.js";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";

const BambooBotCredentialSchema = z.object({
  credentialId: z.string().min(1),
  appId: z.string().min(1),
  appSecret: z.string().min(1),
  revision: z.string().uuid().optional(),
});

const BambooBotCredentialStoreSchema = z.object({
  version: z.literal(1),
  credentials: z.array(BambooBotCredentialSchema),
});

export type BambooBotCredential = z.infer<typeof BambooBotCredentialSchema>;

export class BambooBotCredentialStore {
  private readonly operations = new AsyncQueue();

  private readonly filePath: string;
  private loaded = false;
  private credentials = new Map<string, BambooBotCredential>();

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "plugins", "bamboo-troubleshooter-credentials.json");
  }

  async get(credentialId: string): Promise<BambooBotCredential | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const credential = this.credentials.get(credentialId);
      return credential ? { ...credential } : null;
    });
  }

  async getWithValidity(
    credentialId: string,
  ): Promise<{ credential: BambooBotCredential; isCurrent: () => boolean } | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const credential = this.credentials.get(credentialId);
      return credential
        ? {
            credential: { ...credential },
            isCurrent: () => this.credentials.get(credentialId) === credential,
          }
        : null;
    });
  }

  async configure(input: {
    credentialId: string;
    appId: string;
    appSecret?: string;
  }): Promise<BambooBotCredential> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const credentialId = input.credentialId.trim();
      const appId = input.appId.trim();
      const previous = this.credentials.get(credentialId);
      const appSecret =
        input.appSecret?.trim() || (previous?.appId === appId ? previous.appSecret : "");
      if (!credentialId || !appId || !appSecret) {
        throw new Error("自定义 Bamboo 飞书机器人需要填写 App ID 和 App Secret");
      }
      const revision =
        previous?.appId === appId && previous.appSecret === appSecret
          ? previous.revision
          : randomUUID();
      const credential = BambooBotCredentialSchema.parse({
        credentialId,
        appId,
        appSecret,
        revision,
      });
      const next = new Map(this.credentials);
      next.set(credentialId, credential);
      await this.persist(next);
      return { ...credential };
    });
  }

  async delete(credentialId: string): Promise<boolean> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const next = new Map(this.credentials);
      const deleted = next.delete(credentialId);
      if (deleted) await this.persist(next);
      return deleted;
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!(await pathExists(this.filePath))) {
      this.loaded = true;
      return;
    }
    await ensurePrivateFileAsync(this.filePath);
    const parsed = BambooBotCredentialStoreSchema.parse(
      JSON.parse(await readFile(this.filePath, "utf8")),
    );
    this.credentials = new Map(
      parsed.credentials.map((credential) => [credential.credentialId, credential]),
    );
    this.loaded = true;
  }

  private async persist(credentials: Map<string, BambooBotCredential>): Promise<void> {
    const payload = BambooBotCredentialStoreSchema.parse({
      version: 1,
      credentials: [...credentials.values()],
    });
    await writePrivateFileAtomic(this.filePath, `${JSON.stringify(payload, null, 2)}\n`);
    this.credentials = credentials;
  }
}
