import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from "node:crypto";
import { link, mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  ensurePrivateFileAsync,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
} from "../private-files.js";

const ENCRYPTED_PREFIX = "PASEO_MEMORY_ENCRYPTED_V1\n";

interface EncryptedPayload {
  iv: string;
  tag: string;
  data: string;
}

export class MemoryContentCipher {
  private readonly keyPath: string;
  private key: Buffer | null = null;

  constructor(memoryRoot: string) {
    this.keyPath = path.join(memoryRoot, "content.key");
  }

  static async open(memoryRoot: string): Promise<MemoryContentCipher> {
    const cipher = new MemoryContentCipher(memoryRoot);
    await cipher.loadKey();
    return cipher;
  }

  encode(value: string, encrypted: boolean): string {
    if (!encrypted) {
      return value;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.getKey(), iv);
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const payload: EncryptedPayload = {
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    };
    return `${ENCRYPTED_PREFIX}${JSON.stringify(payload)}`;
  }

  decode(value: string): string {
    if (!value.startsWith(ENCRYPTED_PREFIX)) {
      return value;
    }
    const payload = JSON.parse(value.slice(ENCRYPTED_PREFIX.length)) as EncryptedPayload;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.getKey(),
      Buffer.from(payload.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(payload.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }

  isEncrypted(value: string): boolean {
    return value.startsWith(ENCRYPTED_PREFIX);
  }

  private getKey(): Buffer {
    if (!this.key) throw new Error("Memory cipher is not loaded; await MemoryContentCipher.open()");
    return this.key;
  }

  private async loadKey(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.keyPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(path.dirname(this.keyPath), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
      const temporaryPath = `${this.keyPath}.${randomUUID()}.tmp`;
      try {
        const handle = await open(temporaryPath, "wx", PRIVATE_FILE_MODE);
        try {
          await handle.writeFile(randomBytes(32).toString("base64"), "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        // Publish a complete key without replacing one created by another opener.
        await link(temporaryPath, this.keyPath);
      } catch (publishError) {
        if ((publishError as NodeJS.ErrnoException).code !== "EEXIST") throw publishError;
      } finally {
        await rm(temporaryPath, { force: true });
      }
      raw = await readFile(this.keyPath, "utf8");
    }
    await ensurePrivateFileAsync(this.keyPath);
    const key = Buffer.from(raw.trim(), "base64");
    if (key.length !== 32) {
      throw new Error(`Invalid Paseo memory encryption key: ${this.keyPath}`);
    }
    this.key = key;
  }
}
