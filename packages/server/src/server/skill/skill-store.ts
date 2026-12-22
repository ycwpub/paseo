import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type pino from "pino";
import { z } from "zod";
import equal from "fast-deep-equal";
import {
  SkillSchema,
  SkillCreateInputSchema,
  SkillUpdateInputSchema,
  type Skill,
  type SkillCreateInput,
  type SkillUpdateInput,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";
import { AsyncQueue, pathExists } from "../plugin/async-io.js";

const SKILL_STORE_VERSION = 1;

const SkillStorePayloadSchema = z.object({
  version: z.literal(SKILL_STORE_VERSION),
  skills: z.array(SkillSchema),
});

type SkillStorePayload = z.infer<typeof SkillStorePayloadSchema>;

export interface ImportedSkillInput {
  name: string;
  description?: string;
  content: string;
  path?: string;
  source?: Skill["source"];
  tags?: string[];
  enabled?: boolean;
  pluginId?: string;
  pluginName?: string;
}

function createDefaultPayload(): SkillStorePayload {
  return { version: SKILL_STORE_VERSION, skills: [] };
}

function clonePayload(payload: SkillStorePayload): SkillStorePayload {
  return SkillStorePayloadSchema.parse(JSON.parse(JSON.stringify(payload)));
}

function nowMs(): number {
  return Date.now();
}

function canonicalName(name: string): string {
  return name.trim().toLowerCase();
}

export class SkillStore {
  private readonly operations = new AsyncQueue();
  private readonly filePath: string;
  private readonly logger: pino.Logger;
  private readonly onChanged?: (skills: Skill[]) => void | Promise<void>;
  private loaded = false;
  private payload: SkillStorePayload = createDefaultPayload();

  constructor(options: {
    paseoHome: string;
    logger: pino.Logger;
    onChanged?: (skills: Skill[]) => void | Promise<void>;
  }) {
    this.filePath = path.join(options.paseoHome, "skills.json");
    this.logger = options.logger.child({ module: "skill-store" });
    this.onChanged = options.onChanged;
  }

  list(): Promise<Skill[]> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return clonePayload(this.payload).skills;
    });
  }

  get(id: string): Promise<Skill | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return this.payload.skills.find((skill) => skill.id === id) ?? null;
    });
  }

  create(input: SkillCreateInput): Promise<Skill> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = SkillCreateInputSchema.parse(input);
      const timestamp = nowMs();
      const skill = SkillSchema.parse({
        id: randomUUID(),
        name: parsed.name,
        description: parsed.description,
        source: "user",
        enabled: true,
        content: parsed.content,
        tags: parsed.tags ?? [],
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await this.replaceAndPersist({ ...this.payload, skills: [...this.payload.skills, skill] });
      await this.notifyChanged();
      return skill;
    });
  }

  upsertImported(input: ImportedSkillInput): Promise<Skill> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const name = input.name.trim();
      if (!name) {
        throw new Error("Imported skill name is required");
      }
      const content = input.content.trim();
      if (!content) {
        throw new Error(`Imported skill ${name} has no content`);
      }

      const timestamp = nowMs();
      const index = this.payload.skills.findIndex(
        (skill) => canonicalName(skill.name) === canonicalName(name),
      );
      if (index >= 0) {
        const current = this.payload.skills[index]!;
        if (
          (input.pluginId && current.pluginId !== input.pluginId) ||
          (!input.pluginId && current.pluginId)
        ) {
          this.logger.warn(
            { name, pluginId: input.pluginId, existingPluginId: current.pluginId },
            "Skipping imported skill because another plugin owns the name",
          );
          return SkillSchema.parse(current);
        }
        if (current.source === "user" && !(current.tags ?? []).includes("imported")) {
          this.logger.warn(
            { name, existingSkillId: current.id },
            "Skipping imported skill because a user skill with the same name already exists",
          );
          return SkillSchema.parse(current);
        }
        const next = SkillSchema.parse({
          ...current,
          name,
          description: input.description ?? current.description,
          source: input.source ?? current.source,
          path: input.path,
          content: input.content,
          tags: input.tags ?? current.tags ?? [],
          pluginId: input.pluginId,
          pluginName: input.pluginName,
          // Preserve the user's existing enabled/disabled choice on repeated
          // startup imports. Imported/system skills are enabled by default only
          // when first seen.
          enabled: current.enabled,
        });
        if (equal(current, next)) {
          return SkillSchema.parse(current);
        }
        const skill = SkillSchema.parse({ ...next, updatedAt: timestamp });
        const skills = [...this.payload.skills];
        skills[index] = skill;
        await this.replaceAndPersist({ ...this.payload, skills });
        await this.notifyChanged();
        return skill;
      }

      const skill = SkillSchema.parse({
        id: randomUUID(),
        name,
        description: input.description,
        source: input.source ?? "builtin",
        path: input.path,
        enabled: input.enabled ?? true,
        content: input.content,
        tags: input.tags ?? [],
        pluginId: input.pluginId,
        pluginName: input.pluginName,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await this.replaceAndPersist({ ...this.payload, skills: [...this.payload.skills, skill] });
      await this.notifyChanged();
      return skill;
    });
  }

  update(input: SkillUpdateInput): Promise<Skill | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = SkillUpdateInputSchema.parse(input);
      const index = this.payload.skills.findIndex((skill) => skill.id === parsed.id);
      if (index < 0) return null;
      const current = this.payload.skills[index]!;
      const skill = SkillSchema.parse({
        ...current,
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.content !== undefined ? { content: parsed.content } : {}),
        ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
        ...(parsed.tags !== undefined ? { tags: parsed.tags } : {}),
        updatedAt: nowMs(),
      });
      const skills = [...this.payload.skills];
      skills[index] = skill;
      await this.replaceAndPersist({ ...this.payload, skills });
      await this.notifyChanged();
      return skill;
    });
  }

  delete(id: string): Promise<boolean> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const skills = this.payload.skills.filter((skill) => skill.id !== id);
      if (skills.length === this.payload.skills.length) return false;
      await this.replaceAndPersist({ ...this.payload, skills });
      await this.notifyChanged();
      return true;
    });
  }

  reload(): Promise<{ skills: Skill[]; changed: boolean }> {
    return this.operations.run(async () => {
      const previous = this.payload;
      const next = await this.readPayloadFromDisk();
      this.payload = next;
      this.loaded = true;
      return { skills: clonePayload(next).skills, changed: !equal(previous, next) };
    });
  }

  replaceAll(skills: readonly Skill[]): Promise<Skill[]> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = SkillStorePayloadSchema.parse({
        version: SKILL_STORE_VERSION,
        skills: [...skills],
      });
      await this.replaceAndPersist(parsed);
      await this.notifyChanged();
      return clonePayload(this.payload).skills;
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.payload = await this.readPayloadFromDisk();
    this.loaded = true;
  }

  private async readPayloadFromDisk(): Promise<SkillStorePayload> {
    if (!(await pathExists(this.filePath))) {
      return createDefaultPayload();
    }
    await ensurePrivateFileAsync(this.filePath);
    const raw = await readFile(this.filePath, "utf8");
    try {
      return SkillStorePayloadSchema.parse(JSON.parse(raw));
    } catch (error) {
      this.logger.error({ err: error, filePath: this.filePath }, "Failed to parse skill store");
      throw error;
    }
  }

  private async replaceAndPersist(payload: SkillStorePayload): Promise<void> {
    const parsed = SkillStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }

  private async notifyChanged(): Promise<void> {
    if (!this.onChanged) return;
    try {
      await this.onChanged(clonePayload(this.payload).skills);
    } catch (error) {
      this.logger.warn({ err: error }, "Skill store change hook failed");
    }
  }
}
