import type {
  PluginHttpJobStatus,
  PluginHttpJob,
  PluginHttpListenerRuntime,
  PluginHttpLocalAddress,
  PluginHttpProjectConfig,
  PluginHttpServiceRuntimeStatus,
  PluginHttpServiceSummary,
  PluginHttpTestResponse,
  PluginHttpTestTarget,
} from "@getpaseo/protocol/messages";
import type { PluginHttpServiceDefinition } from "./plugin-package.js";

export interface PluginHttpServiceBinding {
  pluginId: string;
  pluginName: string;
  definition: PluginHttpServiceDefinition;
}

export interface PluginHttpServiceRuntime {
  reconcile(bindings: PluginHttpServiceBinding[]): Promise<void>;
  getStatus(pluginId: string, serviceName: string): PluginHttpServiceSummary | null;
  submit(pluginId: string, serviceName: string, input: unknown): Promise<PluginHttpJob>;
  createDraft(
    pluginId: string,
    serviceName: string,
    projectId: string,
    input: unknown,
  ): Promise<PluginHttpJob>;
  startJob(processId: string): Promise<PluginHttpJob | null>;
  getJob(processId: string): Promise<PluginHttpJob | null>;
  listJobs(options: {
    pluginId?: string;
    serviceName?: string;
    projectId?: string;
    limit?: number;
    statuses?: PluginHttpJobStatus[];
    listenerId?: string;
    routeId?: string;
    createdBefore?: string;
    createdAfter?: string;
  }): Promise<PluginHttpJob[]>;
  updateJob(processId: string, input: unknown): Promise<PluginHttpJob | null>;
  deleteJob(processId: string): Promise<boolean>;
  deleteJobs(processIds: string[]): Promise<{
    deleted: string[];
    skipped: Array<{ processId: string; reason: string }>;
  }>;
  getProjectConfig(
    pluginId: string,
    projectId: string,
  ): Promise<{
    config: PluginHttpProjectConfig;
    runtimes: PluginHttpListenerRuntime[];
  }>;
  saveProjectConfig(config: Omit<PluginHttpProjectConfig, "updatedAt">): Promise<{
    config: PluginHttpProjectConfig;
    runtimes: PluginHttpListenerRuntime[];
  }>;
  getLocalAddresses(): PluginHttpLocalAddress[];
  testProjectRoute(input: {
    pluginId: string;
    projectId: string;
    listenerId: string;
    target: PluginHttpTestTarget;
    body?: Record<string, unknown>;
  }): Promise<Omit<PluginHttpTestResponse, "requestId">>;
  copyProjectConfig?(
    pluginId: string,
    sourceProjectId: string,
    targetProjectId: string,
  ): Promise<PluginHttpProjectConfig | null>;
  cleanupProjectJobs(pluginId: string, projectId: string): Promise<string[]>;
  stop(): Promise<void>;
}

export interface PluginWorkflowMemoryWriter {
  write(input: {
    pluginId: string;
    serviceName: string;
    outputPath: string;
    result: unknown;
  }): Promise<void>;
}

export interface MutablePluginHttpServiceStatus {
  status: PluginHttpServiceRuntimeStatus;
  boundPort: number | null;
  submitUrl: string | null;
  resultUrlTemplate: string | null;
  error: string | null;
}
