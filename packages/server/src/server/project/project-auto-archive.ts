import type { PaseoConfigRaw } from "@getpaseo/protocol/paseo-config-schema";
import {
  readProjectConfigForProject,
  writeProjectConfigForProject,
  type ProjectConfigStorageProject,
} from "./project-config-storage.js";

export interface ProjectArchivePolicy {
  enabled: boolean;
  days: number;
  action?: "archive" | "delete";
}
const DEFAULT_POLICY: Readonly<ProjectArchivePolicy> = Object.freeze({ enabled: false, days: 1 });

/** Project config owns the default policy; channels may independently override it per task. */
export class ProjectAutoArchiveSettings {
  private readonly cache = new Map<string, ProjectArchivePolicy>();
  private readonly writes = new Map<string, Promise<unknown>>();
  constructor(
    private readonly options: {
      paseoHome: string;
      projects: { get(id: string): Promise<ProjectConfigStorageProject | null> };
    },
  ) {}

  get(projectId: string): ProjectArchivePolicy {
    return { ...(this.cache.get(projectId) ?? DEFAULT_POLICY) };
  }

  isSaving(projectId: string): boolean {
    return this.writes.has(projectId);
  }

  async read(projectId: string): Promise<ProjectArchivePolicy> {
    const project = await this.options.projects.get(projectId);
    if (!project) throw new Error("关联 Project 不存在");
    const result = await readProjectConfigForProject({
      paseoHome: this.options.paseoHome,
      project,
    });
    if (!result.ok) {
      this.cache.delete(projectId);
      throw new Error(`无法读取 Project 自动归档配置：${result.error.code}`);
    }
    const policy = result.config?.project?.autoArchive ?? DEFAULT_POLICY;
    this.cache.set(projectId, policy);
    return { ...policy };
  }

  /** Serialize channel-originated changes and never overwrite unrelated Project fields. */
  save<T>(
    projectId: string,
    policy: ProjectArchivePolicy | ((current: ProjectArchivePolicy) => ProjectArchivePolicy),
    persistChannel: () => Promise<T>,
  ): Promise<T> {
    const previous = this.writes.get(projectId) ?? Promise.resolve();
    const write = previous
      .catch(() => undefined)
      .then(async () => {
        const project = await this.options.projects.get(projectId);
        if (!project) throw new Error("关联 Project 不存在");
        const current = await readProjectConfigForProject({
          paseoHome: this.options.paseoHome,
          project,
        });
        if (!current.ok) throw new Error(`无法读取 Project 自动归档配置：${current.error.code}`);
        const original: PaseoConfigRaw = current.config ?? {};
        const resolved =
          typeof policy === "function"
            ? policy(original.project?.autoArchive ?? DEFAULT_POLICY)
            : policy;
        const written = await writeProjectConfigForProject({
          paseoHome: this.options.paseoHome,
          project,
          expectedRevision: current.revision,
          config: {
            ...original,
            project: {
              ...original.project,
              autoArchive: { ...original.project?.autoArchive, ...resolved },
            },
          },
        });
        if (!written.ok) throw new Error(`无法保存 Project 自动归档配置：${written.error.code}`);
        try {
          const value = await persistChannel();
          this.cache.set(projectId, { ...resolved });
          return value;
        } catch (error) {
          const rollback = await writeProjectConfigForProject({
            paseoHome: this.options.paseoHome,
            project,
            expectedRevision: written.revision,
            config: original,
          });
          await this.read(projectId);
          if (!rollback.ok) {
            throw new Error("保存失败，Project 配置已被其他操作修改，无法回滚；请刷新后重试", {
              cause: error,
            });
          }
          throw error;
        }
      });
    this.writes.set(projectId, write);
    void write
      .finally(() => {
        if (this.writes.get(projectId) === write) this.writes.delete(projectId);
      })
      .catch(() => undefined);
    return write;
  }
}
