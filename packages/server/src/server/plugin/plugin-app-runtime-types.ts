import type {
  PluginAppDefaultAgent,
  PluginAppState,
  PluginHttpJob,
} from "@getpaseo/protocol/messages";
import type { PluginProjectUpdate } from "./plugin-project-binding-store.js";

export interface PluginAppConfigureInput {
  pluginId: string;
  appId: string;
  projectId: string;
  defaultAgent: PluginAppDefaultAgent;
  data?: Record<string, unknown>;
}

export interface PluginAppProjectCopyInput {
  pluginId: string;
  appId: string;
  sourceProjectId: string;
  targetProjectId: string;
}

export interface PluginAppGenerateInput {
  pluginId: string;
  appId: string;
  projectId: string;
  prompt: string;
}

export interface PluginAppSubmitInput {
  pluginId: string;
  appId: string;
  projectId: string;
  componentId: string;
  form: Record<string, unknown>;
}

export interface PluginAppRuntime {
  get(pluginId: string, appId: string, projectId: string): Promise<PluginAppState>;
  configure(input: PluginAppConfigureInput): Promise<PluginAppState>;
  updateProject(
    pluginId: string,
    appId: string,
    projectId: string,
    update: PluginProjectUpdate,
  ): Promise<PluginAppState>;
  listProjects(pluginId: string, appId: string): Promise<PluginAppState[]>;
  getHtmlPreview(
    pluginId: string,
    appId: string,
    projectId: string,
  ): Promise<{ html: string; htmlPath: string } | null>;
  copyProject(input: PluginAppProjectCopyInput): Promise<PluginAppState>;
  deleteProject(pluginId: string, appId: string, projectId: string): Promise<boolean>;
  generate(input: PluginAppGenerateInput): Promise<PluginAppState>;
  submit(input: PluginAppSubmitInput): Promise<PluginHttpJob>;
  getJob(processId: string): Promise<PluginHttpJob | null>;
  listJobs(options: {
    pluginId?: string;
    serviceName?: string;
    projectId?: string;
    limit?: number;
  }): Promise<PluginHttpJob[]>;
  updateJob(processId: string, input: unknown): Promise<PluginHttpJob | null>;
  deleteJob(processId: string): Promise<boolean>;
}
