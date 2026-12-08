import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  StoredWorkflowRunsSchema,
  WorkflowRunSchema,
  type WorkflowRun,
} from "@getpaseo/protocol/workflow/types";
import { writeJsonFileAtomic } from "../atomic-file.js";

type WorkflowRunUpdater = (run: WorkflowRun) => WorkflowRun | Promise<WorkflowRun>;

export interface InvalidWorkflowRun {
  filePath: string;
  error: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeHistoricalSteps(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((step: unknown) => {
    if (!isRecord(step)) return step;
    if (step.type === "for") {
      return {
        ...step,
        ...(step.mode === "items" ? { mode: "array" } : {}),
        steps: normalizeHistoricalSteps(step.steps),
      };
    }
    if (step.type === "switch") {
      return {
        ...step,
        cases: Array.isArray(step.cases)
          ? step.cases.map((branch: unknown) =>
              isRecord(branch)
                ? { ...branch, steps: normalizeHistoricalSteps(branch.steps) }
                : branch,
            )
          : step.cases,
        ...(step.defaultSteps !== undefined
          ? { defaultSteps: normalizeHistoricalSteps(step.defaultSteps) }
          : {}),
      };
    }
    return step;
  });
}

function normalizeHistoricalRun(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.scriptSnapshot)) return value;
  const snapshot = { ...value.scriptSnapshot };
  // 仅在历史读取边界兼容已移除的格式。原始文件保持不变，新运行仍使用严格校验；
  // 服务启动时会将未完成的历史运行标记为失败，不会执行这个规范化后的快照。
  if (snapshot.version === 2) {
    snapshot.version = 1;
    delete snapshot.inputContract;
  }
  snapshot.steps = normalizeHistoricalSteps(snapshot.steps);
  return { ...value, scriptSnapshot: snapshot };
}

export class WorkflowRunStore {
  private readonly mutations = new Map<string, Promise<unknown>>();
  private readonly reportedInvalidFiles = new Set<string>();

  constructor(
    private readonly dir: string,
    private readonly onInvalidRun?: (invalidRun: InvalidWorkflowRun) => void,
  ) {}

  private filePath(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  async list(): Promise<WorkflowRun[]> {
    await this.ensureDir();
    const entries = await readdir(this.dir, { withFileTypes: true });
    const runs = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => this.readRun(join(this.dir, entry.name))),
    );
    return StoredWorkflowRunsSchema.parse({ runs: runs.filter((run) => run !== null) }).runs.sort(
      (left, right) => right.startedAt.localeCompare(left.startedAt),
    );
  }

  async get(id: string): Promise<WorkflowRun | null> {
    await this.ensureDir();
    try {
      return await this.readRun(this.filePath(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async create(run: Omit<WorkflowRun, "id">): Promise<WorkflowRun> {
    const created = WorkflowRunSchema.parse({ ...run, id: randomUUID() });
    await this.write(created);
    return created;
  }

  async update(id: string, updater: WorkflowRunUpdater): Promise<WorkflowRun | null> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current) {
        return null;
      }
      const next = await updater(current);
      if (next.id !== id) {
        throw new Error(`Workflow run update cannot change id: ${id}`);
      }
      const updated = WorkflowRunSchema.parse(next);
      await this.write(updated);
      return updated;
    });
  }

  async delete(id: string): Promise<void> {
    await this.serialize(id, async () => {
      await this.ensureDir();
      await rm(this.filePath(id), { force: true });
    });
  }

  private async write(run: WorkflowRun): Promise<void> {
    await this.ensureDir();
    const path = this.filePath(run.id);
    await writeJsonFileAtomic(path, run);
    this.reportedInvalidFiles.delete(path);
  }

  private async readRun(path: string): Promise<WorkflowRun | null> {
    try {
      const content = await readFile(path, "utf8");
      const parsed = WorkflowRunSchema.safeParse(normalizeHistoricalRun(JSON.parse(content)));
      if (parsed.success) {
        this.reportedInvalidFiles.delete(path);
        return parsed.data;
      }
      this.reportInvalidRun(path, parsed.error);
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw error;
      }
      this.reportInvalidRun(path, error);
      return null;
    }
  }

  private reportInvalidRun(filePath: string, error: unknown): void {
    if (this.reportedInvalidFiles.has(filePath)) {
      return;
    }
    this.reportedInvalidFiles.add(filePath);
    this.onInvalidRun?.({ filePath, error });
  }

  private async serialize<T>(id: string, mutation: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(mutation);
    this.mutations.set(id, next);
    try {
      return await next;
    } finally {
      if (this.mutations.get(id) === next) {
        this.mutations.delete(id);
      }
    }
  }
}
