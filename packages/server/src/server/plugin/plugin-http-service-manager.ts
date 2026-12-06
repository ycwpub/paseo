import { AsyncQueue } from "./async-io.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Logger } from "pino";
import {
  PluginHttpProjectConfigSchema,
  type PluginHttpHandler,
  type PluginHttpJob,
  type PluginHttpJobStatus,
  type PluginHttpListener,
  type PluginHttpListenerRuntime,
  type PluginHttpLocalAddress,
  type PluginHttpProjectConfig,
  type PluginHttpServiceSummary,
  type PluginHttpTestResponse,
  type PluginHttpTestTarget,
} from "@getpaseo/protocol/messages";
import {
  buildPluginHttpCustomWorkflow,
  materializePluginHttpCustomWorkflow,
} from "./plugin-http-custom-workflow.js";
import { PluginHttpConfigStore } from "./plugin-http-config-store.js";
import { PluginHttpJobStore } from "./plugin-http-job-store.js";
import { assertLocalHttpHost, listLocalHttpAddresses } from "./plugin-http-local-addresses.js";
import { buildCopiedPluginHttpProjectConfig } from "./plugin-http-project-copy.js";
import {
  normalizePluginHttpJobPath,
  normalizePluginHttpProjectConfigPaths,
  pluginHttpRequestId,
  pluginHttpRequestUrlTemplate,
} from "./plugin-http-request-url.js";
import { executePluginHttpTest } from "./plugin-http-test-request.js";
import type {
  MutablePluginHttpServiceStatus,
  PluginHttpServiceBinding,
  PluginHttpServiceRuntime,
  PluginWorkflowMemoryWriter,
} from "./plugin-http-runtime-types.js";

interface PluginHttpWorkflowRunner {
  runScript(input: {
    scriptPath: string;
    inputPayload: string;
    targetNodeId?: string;
    projectId?: string;
  }): Promise<{ id: string }>;
  waitForRun(runId: string): Promise<{
    status: "running" | "succeeded" | "failed" | "cancelled" | "timed_out";
    outputPayload: string | null;
    error: string | null;
    errorCode: string | null;
    endedAt: string | null;
  }>;
}

interface ActiveRoute {
  binding: PluginHttpServiceBinding;
  authToken: string | null;
  submitPath: string;
  queryPath: string;
  deletePath: string;
}

interface ActiveServer {
  server: Server;
  routes: ActiveRoute[];
}

type PluginHttpMethod = "POST" | "GET" | "DELETE";

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const TERMINAL_STATUSES = new Set<PluginHttpJobStatus>([
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
]);

function serviceKey(pluginId: string, serviceName: string): string {
  return `${pluginId}\u0000${serviceName}`;
}

function serverKey(binding: PluginHttpServiceBinding): string {
  const { host, port, listenerId, projectId, name } = binding.definition;
  if (port === 0) {
    return `${host}\u00000\u0000${binding.pluginId}\u0000${projectId ?? ""}\u0000${listenerId ?? name}`;
  }
  return `${host}\u0000${port}`;
}

function formatHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

function parseJsonResult(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function writeJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", JSON_CONTENT_TYPE);
  response.end(JSON.stringify(payload));
}

function readJsonBody(request: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      if (rejected) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBodyBytes) {
        rejected = true;
        reject(new Error(`Request body exceeds ${maxBodyBytes} bytes`));
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        const value = text ? (JSON.parse(text) as unknown) : {};
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          reject(new Error("Request body must be a JSON object"));
          return;
        }
        resolve(value);
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function authorize(request: IncomingMessage, route: ActiveRoute): boolean {
  if (!route.authToken) return true;
  return request.headers.authorization === `Bearer ${route.authToken}`;
}

function findActiveRoute(
  routes: ActiveRoute[],
  method: string,
  requestPath: string,
): ActiveRoute | undefined {
  if (method === "POST") {
    return routes.find((route) => route.submitPath === requestPath);
  }
  if (method === "GET") {
    return routes.find((route) => route.queryPath === requestPath);
  }
  if (method === "DELETE") {
    return routes.find((route) => route.deletePath === requestPath);
  }
  return undefined;
}

function allowedMethodsForPath(routes: ActiveRoute[], requestPath: string): PluginHttpMethod[] {
  const allowedMethods = new Set<PluginHttpMethod>();
  for (const route of routes) {
    if (route.submitPath === requestPath) allowedMethods.add("POST");
    if (route.queryPath === requestPath) allowedMethods.add("GET");
    if (route.deletePath === requestPath) allowedMethods.add("DELETE");
  }
  return [...allowedMethods];
}

function getPathValue(value: unknown, pathExpression: string): unknown {
  if (!pathExpression) return value;
  let current = value;
  for (const segment of pathExpression.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function applyTemplateValue(value: unknown, context: Record<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map((entry) => applyTemplateValue(entry, context));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, applyTemplateValue(entry, context)]),
    );
  }
  if (typeof value !== "string") return value;
  const exact = /^\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}$/u.exec(value);
  if (exact) return getPathValue(context, exact[1]!);
  return value.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/gu, (_match, expression: string) => {
    const resolved = getPathValue(context, expression);
    if (resolved === undefined || resolved === null) return "";
    return typeof resolved === "string" ? resolved : JSON.stringify(resolved);
  });
}

function applyJsonTemplate(
  template: string | undefined,
  context: Record<string, unknown>,
): unknown {
  const normalized = template?.trim() ?? "";
  if (!normalized) return context.request;
  return applyTemplateValue(JSON.parse(normalized) as unknown, context);
}

function routeServiceName(projectId: string, listenerId: string, routeId: string): string {
  return `${projectId}:${listenerId}:${routeId}`;
}

function listenerRuntimeStatus(
  listener: PluginHttpListener,
  statuses: PluginHttpServiceSummary[],
): PluginHttpListenerRuntime {
  if (!listener.enabled) {
    return { listenerId: listener.id, status: "stopped", boundPort: null, error: null };
  }
  const failed = statuses.find((status) => status.status === "error");
  if (failed) {
    return {
      listenerId: listener.id,
      status: "error",
      boundPort: null,
      error: failed.error,
    };
  }
  const running = statuses.find((status) => status.status === "running");
  if (running) {
    return {
      listenerId: listener.id,
      status: "running",
      boundPort: running.boundPort,
      error: null,
    };
  }
  return {
    listenerId: listener.id,
    status: "stopped",
    boundPort: null,
    error:
      listener.routes.length === 0 && !listener.defaultJobApi?.enabled ? null : "No active routes",
  };
}

export class PluginHttpServiceManager implements PluginHttpServiceRuntime {
  private readonly operations = new AsyncQueue();

  private readonly logger: Logger;
  private readonly store: PluginHttpJobStore;
  private readonly configStore: PluginHttpConfigStore;
  private readonly workflowService: PluginHttpWorkflowRunner;
  private readonly memoryWriter: PluginWorkflowMemoryWriter | null;
  private readonly inlineWorkflowDirectory: string;
  private readonly now: () => Date;
  private readonly localAddressProvider: () => PluginHttpLocalAddress[];
  private readonly statuses = new Map<string, PluginHttpServiceSummary>();
  private readonly bindings = new Map<string, PluginHttpServiceBinding>();
  private activeServers: ActiveServer[] = [];
  private staticBindings: PluginHttpServiceBinding[] = [];
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: {
    paseoHome: string;
    logger: Logger;
    workflowService: PluginHttpWorkflowRunner;
    memoryWriter?: PluginWorkflowMemoryWriter;
    now?: () => Date;
    localAddressProvider?: () => PluginHttpLocalAddress[];
  }) {
    this.logger = options.logger.child({ module: "plugin-http-service-manager" });
    this.store = new PluginHttpJobStore(path.join(options.paseoHome, "plugins", "http-jobs"));
    this.configStore = new PluginHttpConfigStore(
      path.join(options.paseoHome, "plugins", "http-services"),
    );
    this.inlineWorkflowDirectory = path.join(
      options.paseoHome,
      "plugins",
      "http-services",
      "inline-workflows",
    );
    this.workflowService = options.workflowService;
    this.memoryWriter = options.memoryWriter ?? null;
    this.now = options.now ?? (() => new Date());
    this.localAddressProvider = options.localAddressProvider ?? listLocalHttpAddresses;
    this.cleanupTimer = setInterval(async () => {
      void this.cleanupExpiredJobs().catch((error) => {
        this.logger.warn({ err: error }, "Plugin HTTP retention cleanup failed");
      });
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  async reconcile(bindings: PluginHttpServiceBinding[]): Promise<void> {
    return this.operations.run(async () => {
      await this.initialize();
      this.staticBindings = bindings;
      await this.reconcileAll();
    });
  }

  async initialize(): Promise<void> {
    await this.store.initialize(this.now().toISOString());
    await this.configStore.initialize();
  }

  getStatus(pluginId: string, serviceName: string): PluginHttpServiceSummary | null {
    return this.statuses.get(serviceKey(pluginId, serviceName)) ?? null;
  }

  async getProjectConfig(
    pluginId: string,
    projectId: string,
  ): Promise<{ config: PluginHttpProjectConfig; runtimes: PluginHttpListenerRuntime[] }> {
    const config = normalizePluginHttpProjectConfigPaths(
      (await this.configStore.get(pluginId, projectId)) ??
        this.defaultProjectConfig(pluginId, projectId),
    );
    return { config, runtimes: this.projectRuntimes(config) };
  }

  async saveProjectConfig(
    input: Omit<PluginHttpProjectConfig, "updatedAt">,
  ): Promise<{ config: PluginHttpProjectConfig; runtimes: PluginHttpListenerRuntime[] }> {
    return this.operations.run(async () => {
      const config = normalizePluginHttpProjectConfigPaths(
        PluginHttpProjectConfigSchema.parse({
          ...input,
          listeners: input.listeners.map((listener) => ({
            ...listener,
            authTokenEnv: undefined,
          })),
          updatedAt: this.now().toISOString(),
        }),
      );
      this.validateProjectConfig(config);
      await this.configStore.save(config);
      await this.reconcileAll();
      await this.cleanupProjectJobs(config.pluginId, config.projectId);
      return { config, runtimes: this.projectRuntimes(config) };
    });
  }

  getLocalAddresses(): PluginHttpLocalAddress[] {
    return this.localAddressProvider();
  }

  async testProjectRoute(input: {
    pluginId: string;
    projectId: string;
    listenerId: string;
    target: PluginHttpTestTarget;
    body?: Record<string, unknown>;
  }): Promise<Omit<PluginHttpTestResponse, "requestId">> {
    const storedConfig = await this.configStore.get(input.pluginId, input.projectId);
    const config = storedConfig ? normalizePluginHttpProjectConfigPaths(storedConfig) : null;
    if (!config) throw new Error("请先保存并应用 HTTP 服务配置");
    const listener = config.listeners.find((candidate) => candidate.id === input.listenerId);
    if (!listener) throw new Error("监听端口不存在");
    const runtime = this.projectRuntimes(config).find(
      (candidate) => candidate.listenerId === input.listenerId,
    );
    if (!runtime) throw new Error("监听端口运行状态不存在");
    const authToken = listener.authTokenEnv
      ? (process.env[listener.authTokenEnv]?.trim() ?? "")
      : "";
    return await executePluginHttpTest({
      listener,
      runtime,
      target: input.target,
      body: input.body,
      authToken: authToken || undefined,
    });
  }

  async copyProjectConfig(
    pluginId: string,
    sourceProjectId: string,
    targetProjectId: string,
  ): Promise<PluginHttpProjectConfig | null> {
    return this.operations.run(async () => {
      const storedSource = await this.configStore.get(pluginId, sourceProjectId);
      const source = storedSource ? normalizePluginHttpProjectConfigPaths(storedSource) : null;
      if (!source) return null;
      if (await this.configStore.get(pluginId, targetProjectId)) {
        throw new Error("目标 Project 已存在 HTTP 服务配置");
      }
      const config = buildCopiedPluginHttpProjectConfig({
        source,
        targetProjectId,
        timestamp: this.now().toISOString(),
      });
      await this.configStore.save(config);
      await this.reconcileAll();
      return config;
    });
  }

  async submit(pluginId: string, serviceName: string, input: unknown): Promise<PluginHttpJob> {
    const key = serviceKey(pluginId, serviceName);
    const binding = this.bindings.get(key);
    const status = this.statuses.get(key);
    if (!binding || status?.status !== "running") {
      throw new Error(`Plugin HTTP service is not running: ${pluginId}/${serviceName}`);
    }
    return await this.submitBinding(binding, input);
  }

  async createDraft(
    pluginId: string,
    serviceName: string,
    projectId: string,
    input: unknown,
  ): Promise<PluginHttpJob> {
    const binding = this.bindings.get(serviceKey(pluginId, serviceName));
    if (!binding) {
      throw new Error(`Plugin HTTP service is not available: ${pluginId}/${serviceName}`);
    }
    return await this.store.create({
      pluginId,
      serviceName,
      projectId,
      input,
      status: "draft",
      createdAt: this.now().toISOString(),
    });
  }

  async startJob(processId: string): Promise<PluginHttpJob | null> {
    const job = await this.store.get(processId);
    if (!job) return null;
    if (job.status !== "draft") {
      throw new Error("Only draft plugin jobs can be started");
    }
    const key = serviceKey(job.pluginId, job.serviceName);
    const binding = this.bindings.get(key);
    const status = this.statuses.get(key);
    if (!binding || status?.status !== "running") {
      throw new Error(`Plugin HTTP service is not running: ${job.pluginId}/${job.serviceName}`);
    }
    const queued = await this.store.update(processId, (current) => ({
      ...current,
      status: "queued",
      error: null,
      errorCode: null,
      startedAt: null,
      endedAt: null,
    }));
    if (!queued) return null;
    void this.executeJob(binding, queued).catch((error) => {
      this.logger.error(
        {
          err: error,
          processId: queued.id,
          pluginId: queued.pluginId,
          serviceName: queued.serviceName,
        },
        "Draft plugin HTTP processing job failed",
      );
    });
    return queued;
  }

  async getJob(processId: string): Promise<PluginHttpJob | null> {
    return await this.store.get(processId);
  }

  async listJobs(options: {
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
    return await this.store.list(options);
  }

  async updateJob(processId: string, input: unknown): Promise<PluginHttpJob | null> {
    const job = await this.store.get(processId);
    if (!job) return null;
    if (job.status === "queued" || job.status === "running") {
      throw new Error("A running plugin job cannot be edited");
    }
    return await this.store.update(processId, (current) => ({ ...current, input }));
  }

  async deleteJob(processId: string): Promise<boolean> {
    const job = await this.store.get(processId);
    if (!job) return false;
    if (job.status === "queued" || job.status === "running") {
      throw new Error("A running plugin job cannot be deleted");
    }
    return await this.store.delete(processId);
  }

  async deleteJobs(processIds: string[]): Promise<{
    deleted: string[];
    skipped: Array<{ processId: string; reason: string }>;
  }> {
    const deletable: string[] = [];
    const skipped: Array<{ processId: string; reason: string }> = [];
    for (const processId of new Set(processIds)) {
      const job = await this.store.get(processId);
      if (!job) {
        skipped.push({ processId, reason: "Request not found" });
      } else if (job.status === "queued" || job.status === "running") {
        skipped.push({ processId, reason: "Running requests cannot be deleted" });
      } else {
        deletable.push(processId);
      }
    }
    return { deleted: await this.store.deleteMany(deletable), skipped };
  }

  async cleanupProjectJobs(pluginId: string, projectId: string): Promise<string[]> {
    const config = await this.configStore.get(pluginId, projectId);
    if (!config) return [];
    const jobs = await this.store.list({ pluginId, projectId, limit: Number.MAX_SAFE_INTEGER });
    const deletable = new Set<string>();
    const now = this.now().getTime();
    for (const listener of config.listeners) {
      if (!listener.retention.enabled) continue;
      const cutoff = now - listener.retention.maxAgeSeconds * 1000;
      const statuses = new Set(listener.retention.statuses);
      for (const job of jobs) {
        if (
          job.listenerId === listener.id &&
          TERMINAL_STATUSES.has(job.status) &&
          statuses.has(job.status) &&
          Date.parse(job.createdAt) <= cutoff
        ) {
          deletable.add(job.id);
        }
      }
    }
    return await this.store.deleteMany([...deletable]);
  }

  async stop(): Promise<void> {
    return this.operations.run(async () => {
      if (this.cleanupTimer) {
        clearInterval(this.cleanupTimer);
        this.cleanupTimer = null;
      }
      await this.closeServers();
      for (const [key, status] of this.statuses) {
        this.statuses.set(key, {
          ...status,
          status: "stopped",
          boundPort: null,
          submitUrl: null,
          resultUrlTemplate: null,
        });
      }
    });
  }

  private async reconcileAll(): Promise<void> {
    await this.closeServers();
    this.statuses.clear();
    this.bindings.clear();
    const managedPluginIds = new Set(
      (await this.configStore.list()).map((config) => config.pluginId),
    );
    const bindings = [
      ...this.staticBindings.filter((binding) => !managedPluginIds.has(binding.pluginId)),
      ...(
        await Promise.all(
          (
            await this.configStore.list()
          )
            .map(normalizePluginHttpProjectConfigPaths)
            .map((config) => this.managedBindings(config)),
        )
      ).flat(),
    ];
    const groups = new Map<string, PluginHttpServiceBinding[]>();
    for (const binding of bindings) {
      this.bindings.set(serviceKey(binding.pluginId, binding.definition.name), binding);
      this.setStatus(binding, {
        status: "stopped",
        boundPort: null,
        submitUrl: null,
        resultUrlTemplate: null,
        error: null,
      });
      const key = serverKey(binding);
      groups.set(key, [...(groups.get(key) ?? []), binding]);
    }
    for (const group of groups.values()) {
      await this.startGroup(group);
    }
  }

  private async managedBindings(
    config: PluginHttpProjectConfig,
  ): Promise<PluginHttpServiceBinding[]> {
    const bindings: PluginHttpServiceBinding[] = [];
    for (const listener of config.listeners) {
      if (!listener.enabled) continue;
      const common = {
        host: listener.host,
        port: listener.port,
        authTokenEnv: listener.authTokenEnv,
        projectId: config.projectId,
        listenerId: listener.id,
      };
      if (listener.defaultJobApi?.enabled) {
        const workflow = await this.resolveHandlerWorkflow({
          config,
          listener,
          routeId: "default",
          routeName: `${listener.name} 默认异步请求接口`,
          handler: listener.defaultJobApi.handler,
        });
        bindings.push({
          pluginId: config.pluginId,
          pluginName: config.pluginId,
          definition: {
            name: routeServiceName(config.projectId, listener.id, "default"),
            ...common,
            routeId: "default",
            path: listener.defaultJobApi.submitPath,
            queryPath: listener.defaultJobApi.queryPath,
            deletePath: listener.defaultJobApi.deletePath,
            workflowPath: workflow.workflowPath,
            targetNodeId: workflow.targetNodeId,
            requestTemplate: listener.defaultJobApi.requestTemplate,
            responseTemplate: listener.defaultJobApi.responseTemplate,
            maxBodyBytes: 1024 * 1024,
          },
        });
      }
      for (const route of listener.routes) {
        if (!route.enabled) continue;
        const workflow = await this.resolveHandlerWorkflow({
          config,
          listener,
          routeId: route.id,
          routeName: route.name,
          handler: route.handler,
        });
        bindings.push({
          pluginId: config.pluginId,
          pluginName: config.pluginId,
          definition: {
            name: routeServiceName(config.projectId, listener.id, route.id),
            ...common,
            routeId: route.id,
            path: route.path,
            queryPath: route.path,
            deletePath: route.path,
            workflowPath: workflow.workflowPath,
            targetNodeId: workflow.targetNodeId,
            requestTemplate: route.requestTemplate,
            responseTemplate: route.responseTemplate,
            maxBodyBytes: route.maxBodyBytes,
          },
        });
      }
    }
    return bindings;
  }

  private defaultProjectConfig(pluginId: string, projectId: string): PluginHttpProjectConfig {
    const staticBindings = this.staticBindings.filter((binding) => binding.pluginId === pluginId);
    const groups = new Map<string, PluginHttpServiceBinding[]>();
    for (const binding of staticBindings) {
      const key = `${binding.definition.host}\u0000${binding.definition.port}`;
      groups.set(key, [...(groups.get(key) ?? []), binding]);
    }
    const listeners = [...groups.values()].map((bindings, index) => {
      const first = bindings[0]!;
      return {
        id: `listener-${index + 1}`,
        name: index === 0 ? "异步处理服务" : `监听端口 ${index + 1}`,
        enabled: true,
        host: first.definition.host,
        port: first.definition.port,
        authTokenEnv: first.definition.authTokenEnv,
        defaultJobApi: {
          enabled: true,
          submitPath: "/jobs",
          queryPath: "/jobs",
          deletePath: "/jobs",
          handler: {
            mode: "workflow" as const,
            workflowPath: first.definition.workflowPath,
          },
          requestTemplate: "",
          responseTemplate: "",
        },
        routes: bindings.map((binding) => ({
          id: binding.definition.name,
          name: binding.definition.name,
          enabled: true,
          method: "POST" as const,
          path: binding.definition.path,
          requestTemplate: "",
          responseTemplate: "",
          handler: {
            mode: "workflow" as const,
            workflowPath: binding.definition.workflowPath,
          },
          maxBodyBytes: binding.definition.maxBodyBytes,
        })),
        retention: {
          enabled: false,
          maxAgeSeconds: 7 * 24 * 60 * 60,
          statuses: ["succeeded", "failed", "cancelled", "timed_out"] as PluginHttpJobStatus[],
        },
      };
    });
    return PluginHttpProjectConfigSchema.parse({
      version: 1,
      pluginId,
      projectId,
      listeners:
        listeners.length > 0
          ? listeners
          : [
              {
                id: "listener-1",
                name: "异步处理服务",
                enabled: false,
                host: "127.0.0.1",
                port: 0,
                routes: [],
                retention: {},
              },
            ],
      updatedAt: this.now().toISOString(),
    });
  }

  private validateProjectConfig(config: PluginHttpProjectConfig): void {
    const localAddresses = this.getLocalAddresses();
    const listenerIds = new Set<string>();
    for (const listener of config.listeners) {
      if (listenerIds.has(listener.id)) throw new Error(`Duplicate listener ID: ${listener.id}`);
      listenerIds.add(listener.id);
      assertLocalHttpHost(listener.host, localAddresses);
      const routeIds = new Set<string>();
      const routeSignatures = new Set<string>();
      const addRoute = (method: "POST" | "GET" | "DELETE", value: string) => {
        const signature = `${method} ${value}`;
        if (routeSignatures.has(signature)) {
          throw new Error(`${listener.name}: duplicate HTTP route ${signature}`);
        }
        routeSignatures.add(signature);
      };
      if (listener.defaultJobApi?.enabled) {
        addRoute("POST", listener.defaultJobApi.submitPath);
        addRoute("GET", listener.defaultJobApi.queryPath);
        addRoute("DELETE", listener.defaultJobApi.deletePath);
        if (listener.defaultJobApi.requestTemplate.trim()) {
          JSON.parse(listener.defaultJobApi.requestTemplate);
        }
        if (listener.defaultJobApi.responseTemplate.trim()) {
          JSON.parse(listener.defaultJobApi.responseTemplate);
        }
        this.validateHandler(listener.defaultJobApi.handler, `${listener.name} 默认异步请求接口`);
      }
      for (const route of listener.routes) {
        if (routeIds.has(route.id))
          throw new Error(`${listener.name}: duplicate route ID ${route.id}`);
        routeIds.add(route.id);
        if (route.enabled) addRoute("POST", route.path);
        if (route.requestTemplate.trim()) JSON.parse(route.requestTemplate);
        if (route.responseTemplate.trim()) JSON.parse(route.responseTemplate);
        this.validateHandler(route.handler, `${listener.name} / ${route.name}`);
      }
    }
  }

  private validateHandler(handler: PluginHttpHandler, label: string): void {
    if (handler.mode === "workflow") return;
    try {
      buildPluginHttpCustomWorkflow({ name: label, step: handler.step });
    } catch (error) {
      throw new Error(
        `${label}：自定义处理节点配置无效：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private async resolveHandlerWorkflow(input: {
    config: PluginHttpProjectConfig;
    listener: PluginHttpListener;
    routeId: string;
    routeName: string;
    handler: PluginHttpHandler;
  }): Promise<{ workflowPath: string; targetNodeId?: string }> {
    if (input.handler.mode === "workflow") {
      return {
        workflowPath: input.handler.workflowPath,
        targetNodeId: input.handler.targetNodeId,
      };
    }
    return {
      workflowPath: await materializePluginHttpCustomWorkflow({
        directory: this.inlineWorkflowDirectory,
        pluginId: input.config.pluginId,
        projectId: input.config.projectId,
        listenerId: input.listener.id,
        routeId: input.routeId,
        name: `${input.listener.name} / ${input.routeName}`,
        step: input.handler.step,
      }),
    };
  }

  private projectRuntimes(config: PluginHttpProjectConfig): PluginHttpListenerRuntime[] {
    return config.listeners.map((listener) => {
      const statuses = [...this.statuses.values()].filter((status) => {
        const binding = this.bindings.get(serviceKey(config.pluginId, status.name));
        return (
          binding?.definition.projectId === config.projectId &&
          binding.definition.listenerId === listener.id
        );
      });
      return listenerRuntimeStatus(listener, statuses);
    });
  }

  private async startGroup(bindings: PluginHttpServiceBinding[]): Promise<void> {
    const first = bindings[0];
    if (!first) return;
    const routes = this.prepareRoutes(bindings);
    if (routes.length === 0) return;
    const duplicateSignatures = new Set<string>();
    const seenSignatures = new Set<string>();
    for (const route of routes) {
      for (const signature of [
        `POST ${route.submitPath}`,
        `GET ${route.queryPath}`,
        `DELETE ${route.deletePath}`,
      ]) {
        if (seenSignatures.has(signature)) duplicateSignatures.add(signature);
        seenSignatures.add(signature);
      }
    }
    const activeRoutes = routes.filter((route) => {
      const ownSignatures = [
        `POST ${route.submitPath}`,
        `GET ${route.queryPath}`,
        `DELETE ${route.deletePath}`,
      ];
      const duplicate = ownSignatures.find((signature) => duplicateSignatures.has(signature));
      if (!duplicate) return true;
      this.setError(route.binding, `Duplicate HTTP route: ${duplicate}`);
      return false;
    });
    if (activeRoutes.length === 0) return;

    const server = createServer(async (request, response) => {
      void this.handleRequest(activeRoutes, request, response).catch((error) => {
        this.logger.error({ err: error }, "Plugin HTTP request failed");
        if (!response.headersSent) {
          writeJson(response, 500, { error: "Internal server error" });
        } else if (!response.writableEnded) {
          response.end();
        }
      });
    });
    try {
      const boundPort = await this.listen(server, first.definition.host, first.definition.port);
      server.on("error", (error) => {
        for (const route of activeRoutes) this.setError(route.binding, error.message);
      });
      this.activeServers.push({ server, routes: activeRoutes });
      for (const route of activeRoutes) {
        const host = formatHost(route.binding.definition.host);
        const baseUrl = `http://${host}:${boundPort}`;
        this.setStatus(route.binding, {
          status: "running",
          boundPort,
          submitUrl: `${baseUrl}${route.submitPath}`,
          resultUrlTemplate: `${baseUrl}${pluginHttpRequestUrlTemplate(route.queryPath)}`,
          error: null,
        });
      }
    } catch (error) {
      server.close();
      const message = error instanceof Error ? error.message : String(error);
      for (const route of activeRoutes) this.setError(route.binding, message);
      this.logger.warn(
        { err: error, host: first.definition.host, port: first.definition.port },
        "Failed to start plugin HTTP service",
      );
    }
  }

  private prepareRoutes(bindings: PluginHttpServiceBinding[]): ActiveRoute[] {
    const routes: ActiveRoute[] = [];
    const localAddresses = this.getLocalAddresses();
    for (const binding of bindings) {
      const {
        authTokenEnv,
        host,
        path: configuredSubmitPath,
        queryPath: configuredQueryPath,
        deletePath: configuredDeletePath,
      } = binding.definition;
      try {
        assertLocalHttpHost(host, localAddresses);
      } catch (error) {
        this.setError(binding, error instanceof Error ? error.message : String(error));
        continue;
      }
      const authToken = authTokenEnv ? (process.env[authTokenEnv]?.trim() ?? "") : "";
      if (authTokenEnv && !authToken) {
        this.setError(binding, `Authentication environment variable is not set: ${authTokenEnv}`);
        continue;
      }
      routes.push({
        binding,
        authToken: authToken || null,
        submitPath: normalizePluginHttpJobPath(configuredSubmitPath),
        queryPath: normalizePluginHttpJobPath(configuredQueryPath ?? configuredSubmitPath),
        deletePath: normalizePluginHttpJobPath(configuredDeletePath ?? configuredSubmitPath),
      });
    }
    return routes;
  }

  private async handleRequest(
    routes: ActiveRoute[],
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const requestUrl = new URL(request.url ?? "/", "http://plugin.local");
    const method = request.method ?? "GET";
    const matchedRoute = findActiveRoute(routes, method, requestUrl.pathname);
    if (matchedRoute) {
      if (!authorize(request, matchedRoute)) {
        writeJson(response, 401, { error: "Unauthorized" });
        return;
      }
      if (method === "POST") {
        await this.handleSubmission(matchedRoute, request, response);
        return;
      }
      await this.handleJobRequest(matchedRoute, method as "GET" | "DELETE", requestUrl, response);
      return;
    }

    const allowedMethods = allowedMethodsForPath(routes, requestUrl.pathname);
    if (allowedMethods.length > 0) {
      response.setHeader("Allow", allowedMethods.join(", "));
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }
    writeJson(response, 404, { error: "Not found" });
  }

  private async handleJobRequest(
    route: ActiveRoute,
    method: "GET" | "DELETE",
    requestUrl: URL,
    response: ServerResponse,
  ): Promise<void> {
    const processId = pluginHttpRequestId(requestUrl);
    if (!processId) {
      writeJson(response, 400, { error: "Missing request_id query parameter" });
      return;
    }
    const job = await this.store.get(processId);
    if (
      !job ||
      job.pluginId !== route.binding.pluginId ||
      job.serviceName !== route.binding.definition.name
    ) {
      writeJson(response, 404, { error: "Processing job not found" });
      return;
    }
    if (method === "GET") {
      const payload = route.binding.definition.responseTemplate?.trim()
        ? applyJsonTemplate(route.binding.definition.responseTemplate, {
            request: job,
            job,
            result: job.result,
          })
        : job;
      writeJson(response, 200, payload);
      return;
    }
    if (job.status === "queued" || job.status === "running") {
      writeJson(response, 409, { error: "Running requests cannot be deleted" });
      return;
    }
    await this.store.delete(job.id);
    writeJson(response, 200, { processId: job.id, deleted: true });
  }

  private async handleSubmission(
    route: ActiveRoute,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const requestBody = await readJsonBody(request, route.binding.definition.maxBodyBytes);
      const input = route.binding.definition.requestTemplate?.trim()
        ? applyJsonTemplate(route.binding.definition.requestTemplate, { request: requestBody })
        : requestBody;
      const job = await this.submitBinding(route.binding, input);
      const status = this.getStatus(route.binding.pluginId, route.binding.definition.name);
      const standardResponse = {
        processId: job.id,
        status: job.status,
        statusUrl:
          status?.resultUrlTemplate?.replace("{requestId}", encodeURIComponent(job.id)) ?? null,
      };
      const payload = route.binding.definition.responseTemplate?.trim()
        ? applyJsonTemplate(route.binding.definition.responseTemplate, {
            request: standardResponse,
            job,
            result: job.result,
          })
        : standardResponse;
      writeJson(response, 202, payload);
    } catch (error) {
      writeJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async submitBinding(
    binding: PluginHttpServiceBinding,
    input: unknown,
  ): Promise<PluginHttpJob> {
    const job = await this.store.create({
      pluginId: binding.pluginId,
      serviceName: binding.definition.name,
      projectId: binding.definition.projectId,
      listenerId: binding.definition.listenerId,
      routeId: binding.definition.routeId,
      input,
      createdAt: this.now().toISOString(),
    });
    void this.executeJob(binding, job).catch((error) => {
      this.logger.error(
        {
          err: error,
          processId: job.id,
          pluginId: binding.pluginId,
          serviceName: binding.definition.name,
        },
        "Plugin HTTP processing job failed",
      );
    });
    return job;
  }

  private async executeJob(binding: PluginHttpServiceBinding, job: PluginHttpJob): Promise<void> {
    await this.store.update(job.id, (current) => ({
      ...current,
      status: "running",
      startedAt: this.now().toISOString(),
    }));
    try {
      const run = await this.workflowService.runScript({
        scriptPath: binding.definition.workflowPath,
        inputPayload: JSON.stringify(job.input),
        targetNodeId: binding.definition.targetNodeId,
        projectId: job.projectId,
      });
      await this.store.update(job.id, (current) => ({ ...current, workflowRunId: run.id }));
      const completed = await this.workflowService.waitForRun(run.id);
      const result = parseJsonResult(completed.outputPayload);
      if (completed.status === "succeeded" && binding.definition.memory && this.memoryWriter) {
        await this.memoryWriter.write({
          pluginId: binding.pluginId,
          serviceName: binding.definition.name,
          outputPath: binding.definition.memory.outputPath,
          result,
        });
      }
      await this.store.update(job.id, (current) => ({
        ...current,
        status: completed.status === "running" ? "failed" : completed.status,
        result,
        error:
          completed.status === "running"
            ? "Workflow remained running after waitForRun completed"
            : completed.error,
        errorCode: completed.status === "running" ? "INVALID_WORKFLOW_STATE" : completed.errorCode,
        endedAt: completed.endedAt ?? this.now().toISOString(),
      }));
    } catch (error) {
      await this.store.update(job.id, (current) => ({
        ...current,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        errorCode: "HTTP_PROCESSOR_FAILED",
        endedAt: this.now().toISOString(),
      }));
    }
  }

  private async cleanupExpiredJobs(): Promise<void> {
    for (const config of await this.configStore.list()) {
      await this.cleanupProjectJobs(config.pluginId, config.projectId);
    }
  }

  private setError(binding: PluginHttpServiceBinding, error: string): void {
    this.setStatus(binding, {
      status: "error",
      boundPort: null,
      submitUrl: null,
      resultUrlTemplate: null,
      error,
    });
  }

  private setStatus(
    binding: PluginHttpServiceBinding,
    runtime: MutablePluginHttpServiceStatus,
  ): void {
    this.statuses.set(serviceKey(binding.pluginId, binding.definition.name), {
      name: binding.definition.name,
      host: binding.definition.host,
      configuredPort: binding.definition.port,
      boundPort: runtime.boundPort,
      path: binding.definition.path,
      workflowPath: binding.definition.workflowPath,
      status: runtime.status,
      submitUrl: runtime.submitUrl,
      resultUrlTemplate: runtime.resultUrlTemplate,
      error: runtime.error,
    });
  }

  private listen(server: Server, host: string, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        const address = server.address() as AddressInfo | string | null;
        if (!address || typeof address === "string") {
          reject(new Error("Plugin HTTP service did not expose a TCP address"));
          return;
        }
        resolve(address.port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });
  }

  private async closeServers(): Promise<void> {
    const servers = this.activeServers;
    this.activeServers = [];
    await Promise.all(
      servers.map(
        ({ server }) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  }
}
