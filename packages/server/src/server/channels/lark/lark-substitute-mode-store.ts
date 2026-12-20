import { StoreOperations, pathExists } from "../async-storage.js";
import { randomUUID } from "node:crypto";
import { parseLarkAnswerCardActions } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { assertCandidateListSingleProviderForWrite } from "@getpaseo/protocol/model-scenarios";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
  DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeSchema,
  LarkSubstituteModeUpdateInputSchema,
  type LarkSubstituteMode,
  type LarkSubstituteModeCreateInput,
  type LarkSubstituteModeUpdateInput,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import type { StoredLarkChannelBot } from "./lark-channel-store.js";
import type { LarkUserMode } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkRuleTree } from "@getpaseo/protocol/channel/lark/rule-tree";
import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import { isWorkbenchConversationMode } from "./lark-workbench-mode-key.js";

const LARK_SUBSTITUTE_MODE_STORE_VERSION = 4;
const LarkSubstituteModeStorePayloadSchema = z.object({
  version: z.literal(LARK_SUBSTITUTE_MODE_STORE_VERSION),
  migratedLegacyBotIds: z.array(z.string()),
  migratedPersonalModeIds: z.array(z.string()).default([]),
  modes: z.array(LarkSubstituteModeSchema),
});
const StoredLarkSubstituteModePayloadSchema = z.object({
  version: z.number().int(),
  migratedLegacyBotIds: z.array(z.string()).default([]),
  migratedPersonalModeIds: z.array(z.string()).default([]),
  modes: z.array(z.unknown()).default([]),
});

type LarkSubstituteModeStorePayload = z.infer<typeof LarkSubstituteModeStorePayloadSchema>;

function cloneMode(mode: LarkSubstituteMode): LarkSubstituteMode {
  return LarkSubstituteModeSchema.parse({
    ...JSON.parse(JSON.stringify(mode)),
    replyMentionSender: mode.replyMentionSender !== false,
    voiceMessageEnabled: mode.voiceMessageEnabled === true,
  });
}

function migrateStoredMode(value: unknown, storedVersion: number): LarkSubstituteMode {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return LarkSubstituteModeSchema.parse(value);
  }
  const mode = value as Record<string, unknown>;
  const activeTimeRanges = Array.isArray(mode.activeTimeRanges)
    ? mode.activeTimeRanges.map((range) => {
        if (!range || typeof range !== "object" || Array.isArray(range)) return range;
        const record = range as Record<string, unknown>;
        const weekdays = Array.isArray(record.weekdays)
          ? Array.from(
              new Set(record.weekdays.map((weekday) => (weekday === 0 ? 7 : weekday))),
            ).sort((left, right) => Number(left) - Number(right))
          : record.weekdays;
        return { ...record, weekdays };
      })
    : mode.activeTimeRanges;
  const legacyDefaults =
    storedVersion < LARK_SUBSTITUTE_MODE_STORE_VERSION &&
    typeof mode.id === "string" &&
    mode.id.startsWith("legacy-")
      ? {
          customPrompt:
            typeof mode.customPrompt !== "string" || !mode.customPrompt.trim()
              ? DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT
              : mode.customPrompt,
          delaySeconds:
            mode.delaySeconds === 0 || mode.delaySeconds === undefined
              ? DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS
              : mode.delaySeconds,
        }
      : {};
  return migrateLarkTriggerRules(
    LarkSubstituteModeSchema.parse({ ...mode, ...legacyDefaults, activeTimeRanges }),
  );
}

function legacyModeName(bot: StoredLarkChannelBot): string {
  const botName = bot.name?.trim() || bot.config.appId?.trim() || bot.id;
  return `${botName} 的替身模式`;
}

function personalScopeType(scope: LarkUserMode["listenScope"]): "private" | "all_groups" | "all" {
  if (scope === "private") return "private";
  if (scope === "group") return "all_groups";
  return "all";
}

function personalAudienceTree(legacy: LarkUserMode, scope: LarkRuleTree): LarkRuleTree | null {
  if (legacy.audienceAllowTree === null) return null;
  return legacy.audienceAllowTree
    ? { id: "personal-scope-and-rules", type: "and", children: [scope, legacy.audienceAllowTree] }
    : scope;
}

export class LarkSubstituteModeStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  async reload(): Promise<void> {
    return await this.operations.run(async () => {
      if (await pathExists(this.filePath)) {
        await ensurePrivateFileAsync(this.filePath);
        const stored = StoredLarkSubstituteModePayloadSchema.parse(
          JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
        );
        const migrated = LarkSubstituteModeStorePayloadSchema.parse({
          version: LARK_SUBSTITUTE_MODE_STORE_VERSION,
          migratedLegacyBotIds: stored.migratedLegacyBotIds,
          migratedPersonalModeIds: stored.migratedPersonalModeIds,
          modes: stored.modes.map((mode) => migrateStoredMode(mode, stored.version)),
        });
        this.payload = migrated;
        if (
          stored.version !== LARK_SUBSTITUTE_MODE_STORE_VERSION ||
          JSON.stringify(stored.modes) !== JSON.stringify(migrated.modes)
        ) {
          await this.persist(migrated);
        }
      } else {
        this.payload = {
          version: LARK_SUBSTITUTE_MODE_STORE_VERSION,
          migratedLegacyBotIds: [],
          migratedPersonalModeIds: [],
          modes: [],
        };
      }
      this.loaded = true;
    });
  }

  private readonly operations = new StoreOperations();
  static async open(paseoHome: string): Promise<LarkSubstituteModeStore> {
    const store = new LarkSubstituteModeStore(paseoHome);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private loaded = false;
  private payload: LarkSubstituteModeStorePayload = {
    version: LARK_SUBSTITUTE_MODE_STORE_VERSION,
    migratedLegacyBotIds: [],
    migratedPersonalModeIds: [],
    modes: [],
  };

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "channels", "lark-substitute-modes.json");
  }

  getFilePath(): string {
    return this.filePath;
  }

  list(): LarkSubstituteMode[] {
    this.ensureLoaded();
    // Switching or editing a mode must not move another mode under the pointer.
    return this.payload.modes
      .map(cloneMode)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  get(id: string): LarkSubstituteMode | null {
    this.ensureLoaded();
    const mode = this.payload.modes.find((entry) => entry.id === id);
    return mode ? cloneMode(mode) : null;
  }

  isPersonalModeMigrated(id: string): boolean {
    return this.payload.migratedPersonalModeIds.includes(id);
  }

  async migratePersonalModes(legacyModes: readonly LarkUserMode[]): Promise<void> {
    await this.operations.run(async () => {
      this.ensureLoaded();
      const migrated = new Set(this.payload.migratedPersonalModeIds);
      const modes = [...this.payload.modes];
      for (const legacy of legacyModes) {
        if (migrated.has(legacy.id)) continue;
        if (!modes.some((mode) => mode.id === legacy.id)) {
          const identity = { type: "user" as const, accountId: legacy.accountId };
          const scope: LarkRuleTree = {
            id: "personal-scope",
            type: "leaf",
            scope: "conversation",
            rule: {
              id: "personal-scope",
              type: personalScopeType(legacy.listenScope),
            },
          };
          const audienceAllowTree = personalAudienceTree(legacy, scope);
          modes.push(
            migrateLarkTriggerRules(
              LarkSubstituteModeSchema.parse({
                ...legacy,
                botId: "",
                readIdentity: identity,
                replyIdentity: identity,
                audienceAllowTree,
                identityBindings: [
                  {
                    identity,
                    audienceAllowTree,
                    audienceDenyTree: legacy.audienceDenyTree,
                    messageAllowTree: legacy.messageAllowTree,
                    messageDenyTree: legacy.messageDenyTree,
                    listenChats: legacy.listenChats,
                  },
                ],
                disclosure: {
                  enabled: !!legacy.replySignature.trim(),
                  prompt: legacy.replySignature,
                },
                delaySeconds: 0,
                messageContext: {
                  privatePreviousMessageCount: legacy.contextMessages,
                  groupPreviousMessageCount: legacy.contextMessages,
                  groupFollowingMessageCount: 0,
                },
              }),
            ),
          );
        }
        migrated.add(legacy.id);
      }
      if (migrated.size !== this.payload.migratedPersonalModeIds.length)
        await this.persist({ ...this.payload, modes, migratedPersonalModeIds: [...migrated] });
    });
  }

  async create(input: LarkSubstituteModeCreateInput, now: string): Promise<LarkSubstituteMode> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = LarkSubstituteModeCreateInputSchema.parse(input);
      if (parsed.answerCardActions != null) parseLarkAnswerCardActions(parsed.answerCardActions);
      assertCandidateListSingleProviderForWrite(parsed.target?.models);
      const mode = migrateLarkTriggerRules(
        LarkSubstituteModeSchema.parse({
          ...parsed,
          replyMentionSender: parsed.replyMentionSender !== false,
          voiceMessageEnabled: parsed.voiceMessageEnabled === true,
          id: randomUUID(),
          createdAt: now,
          updatedAt: now,
        }),
      );
      await this.persist({ ...this.payload, modes: [...this.payload.modes, mode] });
      return cloneMode(mode);
    });
  }

  async update(
    id: string,
    input: LarkSubstituteModeUpdateInput,
    now: string,
  ): Promise<LarkSubstituteMode | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = LarkSubstituteModeUpdateInputSchema.parse(input);
      if (parsed.answerCardActions != null) parseLarkAnswerCardActions(parsed.answerCardActions);
      const index = this.payload.modes.findIndex((entry) => entry.id === id);
      if (index < 0) return null;
      const current = this.payload.modes[index]!;
      const updated = migrateLarkTriggerRules(
        LarkSubstituteModeSchema.parse({
          ...parsed,
          replyMentionSender: parsed.replyMentionSender ?? current.replyMentionSender ?? true,
          answerCardActions:
            parsed.answerCardActions === undefined
              ? current.answerCardActions
              : parsed.answerCardActions,
          id,
          createdAt: current.createdAt,
          updatedAt: now,
        }),
      );
      assertCandidateListSingleProviderForWrite(updated.target?.models, current.target?.models);
      const modes = [...this.payload.modes];
      modes[index] = updated;
      await this.persist({ ...this.payload, modes });
      return cloneMode(updated);
    });
  }

  async setEnabled(id: string, enabled: boolean, now: string): Promise<LarkSubstituteMode | null> {
    return await this.operations.run(async () => {
      const current = this.get(id);
      return current ? await this.update(id, { ...current, enabled }, now) : null;
    });
  }

  async upsertWorkbenchMode(
    accountId: string,
    chatId: string,
    input: LarkSubstituteModeCreateInput | null,
    now: string,
  ): Promise<LarkSubstituteMode | null> {
    return this.operations.run(async () => {
      this.ensureLoaded();
      const matches = (mode: LarkSubstituteMode) =>
        isWorkbenchConversationMode(mode, accountId, chatId);
      const current = this.payload.modes.find(matches);
      if (!input && !current) return null;
      const parsed = input ? LarkSubstituteModeCreateInputSchema.parse(input) : null;
      const mode = parsed
        ? migrateLarkTriggerRules(
            LarkSubstituteModeSchema.parse({
              ...parsed,
              replyMentionSender: parsed.replyMentionSender !== false,
              voiceMessageEnabled: parsed.voiceMessageEnabled === true,
              id: current?.id ?? randomUUID(),
              createdAt: current?.createdAt ?? now,
              updatedAt: now,
            }),
          )
        : null;
      // Collapse legacy duplicates in the same write that creates, updates or disables the binding.
      const modes = this.payload.modes.map((entry) => {
        if (!matches(entry)) return entry;
        return mode?.id === entry.id ? mode : { ...entry, enabled: false, updatedAt: now };
      });
      if (mode && !current) modes.push(mode);
      await this.persist({ ...this.payload, modes });
      return cloneMode(mode ?? modes.find((entry) => entry.id === current!.id)!);
    });
  }

  async delete(id: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const modes = this.payload.modes.filter((entry) => entry.id !== id);
      if (modes.length === this.payload.modes.length) return false;
      await this.persist({ ...this.payload, modes });
      return true;
    });
  }

  async deleteByBotId(botId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const modes = this.payload.modes.filter((entry) => entry.botId !== botId);
      if (modes.length !== this.payload.modes.length) {
        await this.persist({ ...this.payload, modes });
      }
    });
  }

  async migrateLegacyBots(bots: readonly StoredLarkChannelBot[], now: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const migrated = new Set(this.payload.migratedLegacyBotIds);
      const modes = [...this.payload.modes];
      let changed = false;
      for (const bot of bots) {
        if (migrated.has(bot.id)) continue;
        migrated.add(bot.id);
        changed = true;
        const substitute = bot.config.substitute;
        if (!substitute.openId?.trim()) continue;
        modes.push(
          LarkSubstituteModeSchema.parse({
            id: `legacy-${bot.id}`,
            name: legacyModeName(bot),
            enabled: substitute.enabled,
            botId: bot.id,
            disclosure: {
              enabled: true,
              prompt: substitute.name ? `【代${substitute.name}回复】` : "【替身回复】",
            },
            customPrompt: DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
            delaySeconds: DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
            autoArchiveAgent: false,
            activeTimeRanges: [],
            allowlist: [{ id: `legacy-${bot.id}-allow-all`, type: "all" }],
            denylist: [],
            target: bot.config.target,
            createdAt: now,
            updatedAt: now,
          }),
        );
      }
      if (changed) {
        await this.persist({
          version: LARK_SUBSTITUTE_MODE_STORE_VERSION,
          migratedLegacyBotIds: [...migrated],
          migratedPersonalModeIds: this.payload.migratedPersonalModeIds,
          modes,
        });
      }
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error(
        "LarkSubstituteModeStore is not loaded; await LarkSubstituteModeStore.open()",
      );
  }
  private async load(): Promise<void> {
    await this.reload();
  }

  private async persist(payload: LarkSubstituteModeStorePayload): Promise<void> {
    const parsed = LarkSubstituteModeStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
