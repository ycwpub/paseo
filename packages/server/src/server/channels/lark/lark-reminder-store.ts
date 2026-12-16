import { StoreOperations, pathExists } from "../async-storage.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  LarkReminderCreateInputSchema,
  LarkReminderSchema,
  type LarkReminder,
  type LarkReminderCreateInput,
} from "@getpaseo/protocol/messages";
import { assertLarkReminderAudience } from "@getpaseo/protocol/channel/lark/reminder-types";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";

const LARK_REMINDER_STORE_VERSION = 3;
const LarkReminderStorePayloadSchema = z.object({
  version: z.literal(LARK_REMINDER_STORE_VERSION),
  reminders: z.array(LarkReminderSchema),
});
const StoredLarkReminderStorePayloadSchema = z.object({
  version: z.number().int(),
  reminders: z.array(z.unknown()).default([]),
});

interface LarkReminderStorePayload {
  version: typeof LARK_REMINDER_STORE_VERSION;
  reminders: LarkReminder[];
}

function cloneReminder(reminder: LarkReminder): LarkReminder {
  return LarkReminderSchema.parse(JSON.parse(JSON.stringify(reminder)));
}

export class LarkReminderStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(paseoHome: string): Promise<LarkReminderStore> {
    const store = new LarkReminderStore(paseoHome);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private loaded = false;
  private payload: LarkReminderStorePayload = {
    version: LARK_REMINDER_STORE_VERSION,
    reminders: [],
  };

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "channels", "lark-reminders.json");
  }

  list(): LarkReminder[] {
    this.ensureLoaded();
    // State and delivery updates must not move another reminder under the pointer.
    return this.payload.reminders
      .map(cloneReminder)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  get(id: string): LarkReminder | null {
    this.ensureLoaded();
    const reminder = this.payload.reminders.find((entry) => entry.id === id);
    return reminder ? cloneReminder(reminder) : null;
  }

  async create(
    input: LarkReminderCreateInput,
    now: string,
    binding?: Pick<LarkReminder, "identity" | "revision">,
  ): Promise<LarkReminder> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = LarkReminderCreateInputSchema.parse(input);
      assertLarkReminderAudience(parsed);
      const targetOpenIds = Array.from(new Set(parsed.targetOpenIds.map((entry) => entry.trim())));
      const enabled = parsed.enabled;
      const reminder = LarkReminderSchema.parse({
        id: randomUUID(),
        name: parsed.name?.trim() || parsed.message.slice(0, 80),
        botId: parsed.sender.type === "user" ? "" : (parsed.sender.botId ?? parsed.botId),
        chatId: parsed.chatId,
        targetOpenIds,
        message: parsed.message,
        frequencySeconds: parsed.frequencySeconds,
        sender: parsed.sender,
        identityBindings: parsed.identityBindings,
        ...binding,
        status: enabled ? "active" : "paused",
        createdAt: now,
        updatedAt: now,
        startedAt: enabled ? now : null,
        completedAt: null,
        lastSentAt: null,
        nextRunAt: enabled ? now : null,
        sendCount: 0,
        lastError: null,
        reply: null,
      });
      await this.persist({
        ...this.payload,
        reminders: [...this.payload.reminders, reminder],
      });
      return cloneReminder(reminder);
    });
  }

  async update(
    id: string,
    updater: (reminder: LarkReminder) => LarkReminder,
  ): Promise<LarkReminder | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const index = this.payload.reminders.findIndex((entry) => entry.id === id);
      if (index < 0) return null;
      const current = cloneReminder(this.payload.reminders[index]!);
      const updated = LarkReminderSchema.parse(updater(current));
      if (updated.id !== id) {
        throw new Error(`Lark reminder update cannot change id: ${id}`);
      }
      const reminders = [...this.payload.reminders];
      reminders[index] = updated;
      await this.persist({ ...this.payload, reminders });
      return cloneReminder(updated);
    });
  }

  async delete(id: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const reminders = this.payload.reminders.filter((entry) => entry.id !== id);
      if (reminders.length === this.payload.reminders.length) return false;
      await this.persist({ ...this.payload, reminders });
      return true;
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error("LarkReminderStore is not loaded; await LarkReminderStore.open()");
  }
  private async load(): Promise<void> {
    if (!(await pathExists(this.filePath))) {
      this.loaded = true;
      return;
    }
    await ensurePrivateFileAsync(this.filePath);
    const stored = StoredLarkReminderStorePayloadSchema.parse(
      JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
    );
    this.payload = LarkReminderStorePayloadSchema.parse({
      version: LARK_REMINDER_STORE_VERSION,
      reminders: stored.reminders.map((reminder) => {
        if (!reminder || typeof reminder !== "object" || Array.isArray(reminder)) return reminder;
        const record = reminder as Record<string, unknown>;
        const sender = record.sender as Record<string, unknown> | undefined;
        // 仅修复旧版本没有账号绑定的用户占位记录，保留有效用户身份。
        return {
          ...record,
          botId: record.botId ?? "",
          sender:
            !sender || (sender.type === "user" && !sender.accountId) ? { type: "bot" } : sender,
        };
      }),
    });
    if (stored.version !== LARK_REMINDER_STORE_VERSION) {
      await this.persist(this.payload);
    }
    this.loaded = true;
  }

  private async persist(payload: LarkReminderStorePayload): Promise<void> {
    const parsed = LarkReminderStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
