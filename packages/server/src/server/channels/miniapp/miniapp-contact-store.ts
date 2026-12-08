import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";
import { z } from "zod";
import {
  MiniappDirectorySchema,
  type MiniappContactInput,
  type MiniappDirectory,
} from "@getpaseo/protocol/messages";
import { StoreOperations, pathExists } from "../async-storage.js";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";

const StoredDirectorySchema = MiniappDirectorySchema.extend({ version: z.literal(1) });

function normalizeInput(input: MiniappContactInput): MiniappContactInput {
  const name = input.name.trim();
  const appId = input.appId.trim();
  if (!name) throw new Error("请输入小程序名称");
  if (!appId) throw new Error("请输入 AppID");
  if (name.length > 200) throw new Error("小程序名称最多 200 个字符");
  if (appId.length > 200) throw new Error("AppID 最多 200 个字符");
  return { name, appId };
}

export class MiniappContactStore {
  private readonly operations = new StoreOperations();
  private readonly filePath: string;
  private readonly logger: pino.Logger;
  private readonly listeners = new Set<(directory: MiniappDirectory) => void>();
  private state: MiniappDirectory = { contacts: [], revision: 0 };

  private constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.filePath = path.join(options.paseoHome, "channels", "miniapp-contacts.json");
    this.logger = options.logger.child({ module: "miniapp-contact-store" });
  }

  static async open(options: {
    paseoHome: string;
    logger: pino.Logger;
  }): Promise<MiniappContactStore> {
    const store = new MiniappContactStore(options);
    if (await pathExists(store.filePath)) {
      await ensurePrivateFileAsync(store.filePath);
      const { version: _version, ...directory } = StoredDirectorySchema.parse(
        JSON.parse(await readFile(store.filePath, "utf8")) as unknown,
      );
      const ids = new Set<string>();
      const appIds = new Set<string>();
      for (const contact of directory.contacts) {
        const normalized = normalizeInput(contact);
        if (
          normalized.name !== contact.name ||
          normalized.appId !== contact.appId ||
          ids.has(contact.id) ||
          appIds.has(contact.appId)
        ) {
          throw new Error("小程序通讯录文件包含重复或无效记录");
        }
        ids.add(contact.id);
        appIds.add(contact.appId);
      }
      store.state = directory;
    }
    return store;
  }

  getState(): MiniappDirectory {
    return structuredClone(this.state);
  }

  onChanged(listener: (directory: MiniappDirectory) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  create(input: MiniappContactInput): Promise<MiniappDirectory> {
    return this.operations.run(async () => {
      const normalized = normalizeInput(input);
      this.assertUnique(normalized.appId);
      return this.persist([
        ...this.state.contacts,
        { ...normalized, id: randomUUID(), updatedAt: new Date().toISOString() },
      ]);
    });
  }

  update(id: string, input: MiniappContactInput): Promise<MiniappDirectory> {
    return this.operations.run(async () => {
      const normalized = normalizeInput(input);
      if (!this.state.contacts.some((contact) => contact.id === id)) {
        throw new Error("小程序联系人不存在，请刷新后重试");
      }
      this.assertUnique(normalized.appId, id);
      return this.persist(
        this.state.contacts.map((contact) =>
          contact.id === id
            ? { ...contact, ...normalized, updatedAt: new Date().toISOString() }
            : contact,
        ),
      );
    });
  }

  deleteMany(ids: readonly string[]): Promise<MiniappDirectory> {
    return this.operations.run(async () => {
      const requested = new Set(ids);
      const contacts = this.state.contacts.filter((contact) => !requested.has(contact.id));
      if (contacts.length === this.state.contacts.length) return this.getState();
      return this.persist(contacts);
    });
  }

  private assertUnique(appId: string, exceptId?: string): void {
    if (this.state.contacts.some((contact) => contact.appId === appId && contact.id !== exceptId)) {
      throw new Error(`AppID 已存在：${appId}`);
    }
  }

  private async persist(contacts: MiniappDirectory["contacts"]): Promise<MiniappDirectory> {
    const next = StoredDirectorySchema.parse({
      version: 1,
      contacts,
      revision: this.state.revision + 1,
    });
    await writePrivateFileAtomic(this.filePath, JSON.stringify(next, null, 2));
    this.state = { contacts: next.contacts, revision: next.revision };
    for (const listener of this.listeners) {
      try {
        this.operations.detached(() => listener(this.getState()));
      } catch (error) {
        this.logger.warn({ err: error }, "Miniapp directory change listener failed");
      }
    }
    return this.getState();
  }
}
