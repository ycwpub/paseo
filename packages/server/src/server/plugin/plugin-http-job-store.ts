import { AsyncQueue, pathExists, ensurePrivateDirectoryAsync } from "./async-io.js";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  PluginHttpJobSchema,
  type PluginHttpJob,
  type PluginHttpJobStatus,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";

type PluginHttpJobUpdater = (job: PluginHttpJob) => PluginHttpJob;

const JOB_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function readProjectId(input: unknown): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const value = record.projectId ?? record.project_id;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function activityTimestamp(job: PluginHttpJob): string {
  return job.endedAt ?? job.startedAt ?? job.createdAt;
}

function matchesJobListOptions(
  job: PluginHttpJob,
  options: {
    pluginId?: string;
    serviceName?: string;
    projectId?: string;
    statuses?: PluginHttpJobStatus[];
    listenerId?: string;
    routeId?: string;
    createdBefore?: string;
    createdAfter?: string;
  },
): boolean {
  if (options.pluginId && job.pluginId !== options.pluginId) return false;
  if (options.serviceName && job.serviceName !== options.serviceName) return false;
  if (
    options.projectId &&
    job.projectId !== options.projectId &&
    readProjectId(job.input) !== options.projectId
  ) {
    return false;
  }
  if (options.statuses?.length && !options.statuses.includes(job.status)) return false;
  if (options.listenerId && job.listenerId !== options.listenerId) return false;
  if (options.routeId && job.routeId !== options.routeId) return false;
  if (options.createdBefore && job.createdAt >= options.createdBefore) return false;
  if (options.createdAfter && job.createdAt <= options.createdAfter) return false;
  return true;
}

export class PluginHttpJobStore {
  private readonly operations = new AsyncQueue();
  private loaded = false;
  private readonly jobs = new Map<string, PluginHttpJob>();

  constructor(private readonly directory: string) {}

  initialize(now = new Date().toISOString()): Promise<void> {
    return this.operations.run(async () => await this.ensureLoaded(now));
  }

  private async ensureLoaded(now = new Date().toISOString()): Promise<void> {
    if (this.loaded) return;
    await ensurePrivateDirectoryAsync(this.directory);
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -".json".length);
      let job: PluginHttpJob | null = null;
      try {
        job = await this.readJob(id);
      } catch {
        continue;
      }
      if (!job || (job.status !== "queued" && job.status !== "running")) continue;
      await this.write({
        ...job,
        status: "failed",
        error: "Daemon restarted before the HTTP processing job completed",
        errorCode: "DAEMON_RESTARTED",
        endedAt: now,
      });
    }
    this.loaded = true;
  }

  async create(input: {
    pluginId: string;
    serviceName: string;
    projectId?: string;
    listenerId?: string;
    routeId?: string;
    status?: PluginHttpJobStatus;
    input: unknown;
    createdAt: string;
  }): Promise<PluginHttpJob> {
    const job = PluginHttpJobSchema.parse({
      id: randomUUID(),
      pluginId: input.pluginId,
      serviceName: input.serviceName,
      projectId: input.projectId,
      listenerId: input.listenerId,
      routeId: input.routeId,
      status: input.status ?? "queued",
      input: input.input,
      result: null,
      workflowRunId: null,
      error: null,
      errorCode: null,
      createdAt: input.createdAt,
      startedAt: null,
      endedAt: null,
    });
    await this.serialize(async () => {
      await this.write(job);
      return Promise.resolve();
    });
    return job;
  }

  async get(id: string): Promise<PluginHttpJob | null> {
    return await this.serialize(async () => await this.readJob(id));
  }

  private async readJob(id: string): Promise<PluginHttpJob | null> {
    const cached = this.jobs.get(id);
    if (cached) return cached;
    const filePath = this.filePath(id);
    if (!filePath || !(await pathExists(filePath))) return null;
    await ensurePrivateFileAsync(filePath);
    const job = PluginHttpJobSchema.parse(JSON.parse(await readFile(filePath, "utf8")) as unknown);
    this.jobs.set(job.id, job);
    return job;
  }

  async list(options: {
    pluginId?: string;
    serviceName?: string;
    projectId?: string;
    limit?: number;
    statuses?: PluginHttpJobStatus[];
    listenerId?: string;
    routeId?: string;
    createdBefore?: string;
    createdAfter?: string;
  }): Promise<PluginHttpJob[]> {
    return await this.serialize(async () => {
      const jobs: PluginHttpJob[] = [];
      for (const job of this.jobs.values()) {
        if (!matchesJobListOptions(job, options)) continue;
        jobs.push(job);
      }
      jobs.sort((left, right) => activityTimestamp(right).localeCompare(activityTimestamp(left)));
      return jobs.slice(0, options.limit ?? 100);
    });
  }

  async update(id: string, updater: PluginHttpJobUpdater): Promise<PluginHttpJob | null> {
    return await this.serialize(async () => {
      const current = await this.readJob(id);
      if (!current) return Promise.resolve(null);
      const updated = PluginHttpJobSchema.parse(updater(PluginHttpJobSchema.parse(current)));
      if (updated.id !== id) {
        throw new Error(`Plugin HTTP job update cannot change id: ${id}`);
      }
      await this.write(updated);
      return Promise.resolve(updated);
    });
  }

  async delete(id: string): Promise<boolean> {
    return await this.serialize(async () => {
      const filePath = this.filePath(id);
      if (!filePath || (!this.jobs.has(id) && !(await pathExists(filePath)))) {
        return Promise.resolve(false);
      }
      await rm(filePath, { force: true });
      this.jobs.delete(id);
      return Promise.resolve(true);
    });
  }

  async deleteMany(ids: string[]): Promise<string[]> {
    const deleted: string[] = [];
    for (const id of new Set(ids)) {
      if (await this.delete(id)) deleted.push(id);
    }
    return deleted;
  }

  private filePath(id: string): string | null {
    return JOB_ID_PATTERN.test(id) ? path.join(this.directory, `${id}.json`) : null;
  }

  private async write(job: PluginHttpJob): Promise<void> {
    await ensurePrivateDirectoryAsync(this.directory);
    const filePath = this.filePath(job.id);
    if (!filePath) throw new Error(`Invalid Plugin HTTP job ID: ${job.id}`);
    await writePrivateFileAtomic(filePath, JSON.stringify(job, null, 2));
    this.jobs.set(job.id, job);
  }

  private serialize<T>(mutation: () => Promise<T>): Promise<T> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return mutation();
    });
  }
}
