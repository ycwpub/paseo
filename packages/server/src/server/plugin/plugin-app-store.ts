import { AsyncQueue, pathExists, ensurePrivateDirectoryAsync } from "./async-io.js";
import { readFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  PluginAppStateSchema,
  type PluginAppDefinition,
  type PluginAppState,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";
import { renderPluginAppHtml } from "./plugin-app-html-export.js";

function safeSegment(value: string, label: string): string {
  const normalized = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(normalized)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return normalized;
}

export class PluginAppStore {
  private readonly operations = new AsyncQueue();

  constructor(private readonly root: string) {}

  async get(
    pluginId: string,
    definition: PluginAppDefinition,
    projectId: string,
    now = new Date().toISOString(),
  ): Promise<PluginAppState> {
    return this.operations.run(async () => {
      const filePath = this.filePath(pluginId, definition.id, projectId);
      if (!(await pathExists(filePath))) {
        return PluginAppStateSchema.parse({
          pluginId,
          appId: definition.id,
          projectId,
          defaultAgent: null,
          category: definition.category,
          name: definition.initialDocument?.title,
          knowledge: "",
          data: {},
          document: definition.initialDocument ?? null,
          conversation: [],
          createdAt: now,
          updatedAt: now,
        });
      }
      await ensurePrivateFileAsync(filePath);
      const state = PluginAppStateSchema.parse(
        JSON.parse(await readFile(filePath, "utf8")) as unknown,
      );
      if (
        state.pluginId !== pluginId ||
        state.appId !== definition.id ||
        state.projectId !== projectId
      ) {
        throw new Error(
          `Stored plugin app identity does not match ${pluginId}/${definition.id}/${projectId}`,
        );
      }
      return state;
    });
  }

  async save(state: PluginAppState): Promise<PluginAppState> {
    return this.operations.run(async () => {
      const parsed = PluginAppStateSchema.parse(state);
      if (!parsed.projectId) {
        throw new Error("Project-scoped plugin app state requires projectId");
      }
      const filePath = this.filePath(parsed.pluginId, parsed.appId, parsed.projectId);
      const htmlPath = parsed.document
        ? this.htmlPath(parsed.pluginId, parsed.appId, parsed.projectId)
        : undefined;
      const persisted = PluginAppStateSchema.parse({ ...parsed, htmlPath });
      await ensurePrivateDirectoryAsync(path.dirname(filePath));
      if (persisted.document && htmlPath) {
        await writePrivateFileAtomic(htmlPath, renderPluginAppHtml(persisted.document));
      }
      await writePrivateFileAtomic(filePath, JSON.stringify(persisted, null, 2));
      return persisted;
    });
  }

  async getHtmlPreview(
    pluginId: string,
    definition: PluginAppDefinition,
    projectId: string,
  ): Promise<{ html: string; htmlPath: string } | null> {
    const current = await this.get(pluginId, definition, projectId);
    if (!current.document) return null;
    const saved = await this.save(current);
    if (!saved.htmlPath) return null;
    await ensurePrivateFileAsync(saved.htmlPath);
    return {
      html: await readFile(saved.htmlPath, "utf8"),
      htmlPath: saved.htmlPath,
    };
  }

  async list(pluginId: string, definition: PluginAppDefinition): Promise<PluginAppState[]> {
    return this.operations.run(async () => {
      const projectsRoot = this.projectsRoot(pluginId, definition.id);
      if (!(await pathExists(projectsRoot))) return [];
      const states: PluginAppState[] = [];
      for (const entry of await readdir(projectsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const filePath = path.join(projectsRoot, entry.name, "state.json");
        if (!(await pathExists(filePath))) continue;
        try {
          await ensurePrivateFileAsync(filePath);
          const state = PluginAppStateSchema.parse(
            JSON.parse(await readFile(filePath, "utf8")) as unknown,
          );
          if (state.pluginId === pluginId && state.appId === definition.id && state.projectId) {
            states.push(state);
          }
        } catch {
          // Ignore corrupt or stale entries so one project does not hide the rest.
        }
      }
      return states.toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    });
  }

  async delete(pluginId: string, appId: string, projectId: string): Promise<boolean> {
    return this.operations.run(async () => {
      const projectRoot = path.dirname(this.filePath(pluginId, appId, projectId));
      if (!(await pathExists(projectRoot))) return false;
      await rm(projectRoot, { recursive: true, force: true });
      return true;
    });
  }

  private projectsRoot(pluginId: string, appId: string): string {
    return path.join(
      this.root,
      safeSegment(pluginId, "plugin ID"),
      "apps",
      safeSegment(appId, "app ID"),
      "projects",
    );
  }

  private filePath(pluginId: string, appId: string, projectId: string): string {
    const projectKey = createHash("sha256").update(projectId).digest("hex");
    return path.join(this.projectsRoot(pluginId, appId), projectKey, "state.json");
  }

  private htmlPath(pluginId: string, appId: string, projectId: string): string {
    return path.join(path.dirname(this.filePath(pluginId, appId, projectId)), "preview.html");
  }
}
