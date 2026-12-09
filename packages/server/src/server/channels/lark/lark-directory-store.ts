import { StoreOperations, pathExists } from "../async-storage.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";
import { z } from "zod";
import {
  LarkDirectoryChatSchema,
  LarkDirectorySchema,
  LarkDirectoryUserSchema,
  type LarkDirectory,
  type LarkDirectoryChat,
  type LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import {
  inferLarkGroupId,
  normalizeLarkDirectoryEmail,
  normalizeLarkDirectoryDisplayName,
  pickLarkDirectoryDisplayName,
} from "./lark-directory-identity.js";

const LARK_DIRECTORY_STORE_VERSION = 1;

// Provenance stays local: older clients only need the resulting display name.
const StoredLarkDirectoryUserSchema = LarkDirectoryUserSchema.extend({
  displayNameSource: z.enum(["manual", "automatic"]).optional(),
});
type StoredLarkDirectoryUser = z.infer<typeof StoredLarkDirectoryUserSchema>;

const LarkDirectoryStorePayloadSchema = z.object({
  version: z.literal(LARK_DIRECTORY_STORE_VERSION),
  users: z.array(StoredLarkDirectoryUserSchema),
  chats: z.array(LarkDirectoryChatSchema),
});

type LarkDirectoryStorePayload = z.infer<typeof LarkDirectoryStorePayloadSchema>;

export interface LarkDirectoryUserWriteOptions {
  fillMissingNamesOnly?: boolean;
  requireExistingUser?: boolean;
  canWrite?: () => boolean;
}

function cloneDirectory(payload: LarkDirectoryStorePayload): LarkDirectory {
  return LarkDirectorySchema.parse(JSON.parse(JSON.stringify(payload)));
}

function automaticUserName(
  incoming: string | null | undefined,
  existing: StoredLarkDirectoryUser | undefined,
): Pick<StoredLarkDirectoryUser, "displayName" | "displayNameSource"> {
  // Existing files predate provenance; keep any valid name rather than risk losing a note.
  const protectedName =
    existing?.displayNameSource !== "automatic" &&
    normalizeLarkDirectoryDisplayName(existing?.displayName);
  return {
    displayName: protectedName || pickLarkDirectoryDisplayName(incoming, existing?.displayName),
    displayNameSource: protectedName ? "manual" : "automatic",
  };
}

export class LarkDirectoryStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(options: {
    paseoHome: string;
    logger: pino.Logger;
  }): Promise<LarkDirectoryStore> {
    const store = new LarkDirectoryStore(options);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private readonly logger: pino.Logger;
  private loaded = false;
  private payload: LarkDirectoryStorePayload = {
    version: LARK_DIRECTORY_STORE_VERSION,
    users: [],
    chats: [],
  };

  constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.filePath = path.join(options.paseoHome, "channels", "lark-directory.json");
    this.logger = options.logger.child({ module: "lark-directory-store" });
  }

  getState(): LarkDirectory {
    this.ensureLoaded();
    return cloneDirectory(this.payload);
  }

  findUser(appId: string, openId: string): LarkDirectoryUser | null {
    this.ensureLoaded();
    const user = this.payload.users.find(
      (entry) => entry.appId === appId && entry.openId === openId,
    );
    return user ? LarkDirectoryUserSchema.parse(user) : null;
  }

  findChat(appId: string, chatId: string): LarkDirectoryChat | null {
    this.ensureLoaded();
    return (
      this.payload.chats.find((entry) => entry.appId === appId && entry.chatId === chatId) ?? null
    );
  }

  async upsertResolvedUsers(
    appId: string,
    users: readonly { email?: string | null; openId: string; displayName?: string | null }[],
    now: string,
    options: LarkDirectoryUserWriteOptions = {},
  ): Promise<LarkDirectoryUser[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      if (options.canWrite && !options.canWrite()) return [];
      const next = structuredClone(this.payload);
      const result: LarkDirectoryUser[] = [];
      for (const user of users) {
        const openId = user.openId.trim();
        if (!openId) continue;
        if (
          options.requireExistingUser &&
          !next.users.some((entry) => entry.appId === appId && entry.openId === openId)
        )
          continue;
        const email = normalizeLarkDirectoryEmail(user.email);
        const existing = next.users.find(
          (entry) =>
            entry.appId === appId &&
            (entry.openId === openId || (email !== null && entry.email === email)),
        );
        const record = StoredLarkDirectoryUserSchema.parse({
          appId,
          email: email ?? existing?.email ?? null,
          openId,
          ...automaticUserName(
            options.fillMissingNamesOnly
              ? pickLarkDirectoryDisplayName(existing?.displayName, user.displayName)
              : user.displayName,
            existing,
          ),
          firstMessageContent: existing?.firstMessageContent ?? null,
          firstMessageAt: existing?.firstMessageAt ?? null,
          updatedAt: now,
        });
        next.users = next.users.filter(
          (entry) =>
            entry.appId !== appId ||
            (entry.openId !== openId && (email === null || entry.email !== email)),
        );
        next.users.push(record);
        result.push(LarkDirectoryUserSchema.parse(record));
      }
      await this.persist(next);
      return result;
    });
  }

  async observeUser(
    appId: string,
    input: {
      openId: string;
      email?: string | null;
      displayName?: string | null;
      firstMessageContent?: string | null;
      firstMessageAt?: string | null;
    },
    now: string,
  ): Promise<LarkDirectoryUser> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const openId = input.openId.trim();
      if (!openId) throw new Error("飞书联系人 Open ID 不能为空");
      const existing = this.payload.users.find(
        (entry) => entry.appId === appId && entry.openId === openId,
      );
      const record = StoredLarkDirectoryUserSchema.parse({
        appId,
        email: normalizeLarkDirectoryEmail(input.email) ?? existing?.email ?? null,
        openId,
        ...automaticUserName(input.displayName, existing),
        firstMessageContent: existing?.firstMessageContent ?? input.firstMessageContent ?? null,
        firstMessageAt: existing?.firstMessageAt ?? input.firstMessageAt ?? null,
        updatedAt: now,
      });
      await this.persist({
        ...this.payload,
        users: [
          ...this.payload.users.filter((entry) => entry.appId !== appId || entry.openId !== openId),
          record,
        ],
      });
      return LarkDirectoryUserSchema.parse(record);
    });
  }

  async fillMissingUserNames(
    appId: string,
    users: readonly { openId: string; displayName: string | null }[],
    now: string,
  ): Promise<LarkDirectoryUser[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const names = new Map(
        users.flatMap((user) => {
          const name = normalizeLarkDirectoryDisplayName(user.displayName);
          return name ? [[user.openId, name] as const] : [];
        }),
      );
      const filled: LarkDirectoryUser[] = [];
      const records = this.payload.users.map((user) => {
        const name = user.appId === appId ? names.get(user.openId) : null;
        if (!name || normalizeLarkDirectoryDisplayName(user.displayName)) return user;
        const record = StoredLarkDirectoryUserSchema.parse({
          ...user,
          displayName: name,
          displayNameSource: "automatic",
          updatedAt: now,
        });
        filled.push(LarkDirectoryUserSchema.parse(record));
        return record;
      });
      if (filled.length > 0) await this.persist({ ...this.payload, users: records });
      return filled;
    });
  }

  async updateUser(
    appId: string,
    openId: string,
    input: { email: string | null; displayName: string | null },
    now: string,
  ): Promise<LarkDirectoryUser | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const existing = this.findUser(appId, openId);
      if (!existing) return null;
      const record = StoredLarkDirectoryUserSchema.parse({
        ...existing,
        email: normalizeLarkDirectoryEmail(input.email),
        displayName: input.displayName?.trim() || null,
        displayNameSource: normalizeLarkDirectoryDisplayName(input.displayName)
          ? "manual"
          : "automatic",
        updatedAt: now,
      });
      await this.persist({
        ...this.payload,
        users: this.payload.users.map((entry) =>
          entry.appId === appId && entry.openId === openId ? record : entry,
        ),
      });
      return LarkDirectoryUserSchema.parse(record);
    });
  }

  async createUser(
    appId: string,
    openId: string,
    input: { email: string | null; displayName: string | null },
    now: string,
  ): Promise<LarkDirectoryUser> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const normalizedAppId = appId.trim();
      const normalizedOpenId = openId.trim();
      if (!normalizedAppId || !normalizedOpenId) {
        throw new Error("飞书机器人 App ID 和联系人 ou_id 不能为空");
      }
      if (this.findUser(normalizedAppId, normalizedOpenId)) {
        throw new Error(`联系人已存在：${normalizedOpenId}`);
      }
      const record = StoredLarkDirectoryUserSchema.parse({
        appId: normalizedAppId,
        openId: normalizedOpenId,
        email: normalizeLarkDirectoryEmail(input.email),
        displayName: input.displayName?.trim() || null,
        displayNameSource: normalizeLarkDirectoryDisplayName(input.displayName)
          ? "manual"
          : "automatic",
        firstMessageContent: null,
        firstMessageAt: null,
        updatedAt: now,
      });
      await this.persist({ ...this.payload, users: [...this.payload.users, record] });
      return LarkDirectoryUserSchema.parse(record);
    });
  }

  async deleteUsers(appId: string, openIds: readonly string[]): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const normalizedAppId = appId.trim();
      const requested = new Set(openIds.map((openId) => openId.trim()).filter(Boolean));
      if (!normalizedAppId || requested.size === 0) return [];
      const deletedOpenIds = this.payload.users
        .filter((entry) => entry.appId === normalizedAppId && requested.has(entry.openId))
        .map((entry) => entry.openId);
      if (deletedOpenIds.length === 0) return [];
      await this.persist({
        ...this.payload,
        users: this.payload.users.filter(
          (entry) => entry.appId !== normalizedAppId || !requested.has(entry.openId),
        ),
      });
      return deletedOpenIds;
    });
  }

  async clearFirstMessageContents(appId: string, now: string): Promise<number> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      let clearedCount = 0;
      const users = this.payload.users.map((entry) => {
        if (entry.appId !== appId || entry.firstMessageContent == null) {
          return entry;
        }
        clearedCount += 1;
        return StoredLarkDirectoryUserSchema.parse({
          ...entry,
          firstMessageContent: null,
          updatedAt: now,
        });
      });
      if (clearedCount > 0) {
        await this.persist({ ...this.payload, users });
      }
      return clearedCount;
    });
  }

  async upsertChats(
    appId: string,
    chats: readonly { groupId: string; chatId: string; name: string }[],
    now: string,
  ): Promise<LarkDirectoryChat[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = structuredClone(this.payload);
      const result: LarkDirectoryChat[] = [];
      for (const chat of chats) {
        const existing = next.chats.find(
          (entry) => entry.appId === appId && entry.chatId === chat.chatId,
        );
        const incomingGroupId = chat.groupId.trim();
        const groupIdCandidate =
          incomingGroupId && incomingGroupId !== chat.chatId
            ? incomingGroupId
            : (existing?.groupId ?? incomingGroupId);
        const record = LarkDirectoryChatSchema.parse({
          appId,
          groupId: inferLarkGroupId({
            groupId: groupIdCandidate,
            chatId: chat.chatId,
            name: chat.name,
          }),
          chatId: chat.chatId,
          name: chat.name.trim() || existing?.name || chat.chatId,
          updatedAt: now,
        });
        next.chats = next.chats.filter(
          (entry) => entry.appId !== appId || entry.chatId !== chat.chatId,
        );
        next.chats.push(record);
        result.push(record);
      }
      await this.persist(next);
      return result;
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error("LarkDirectoryStore is not loaded; await LarkDirectoryStore.open()");
  }
  private async load(): Promise<void> {
    if (!(await pathExists(this.filePath))) {
      this.loaded = true;
      return;
    }
    await ensurePrivateFileAsync(this.filePath);
    try {
      this.payload = LarkDirectoryStorePayloadSchema.parse(
        JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
      );
    } catch (error) {
      this.logger.error({ err: error, filePath: this.filePath }, "Failed to parse Lark directory");
      throw error;
    }
    this.loaded = true;
  }

  private async persist(payload: LarkDirectoryStorePayload): Promise<void> {
    const parsed = LarkDirectoryStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
