import type {
  MiniappContactInput,
  LarkUserIdentityAction,
  McpServer,
  McpServerCreateInput,
  McpServerUpdateInput,
  LocalResourceExistingPolicy,
  LocalResourceMissingPolicy,
  LocalResourceSnapshot,
  PaseoMemorySyncSelection,
  PaseoMemoryUpdateInput,
  PaseoMemorySyncSnapshot,
  PluginAppDefaultAgent,
  PluginAppState,
  PluginHttpJob,
  PluginHttpJobStatus,
  PluginHttpProjectConfig,
  PluginHttpTestTarget,
  PluginInstallSource,
  PluginMarketplaceSummary,
  PluginState,
  PluginSummary,
  SessionInboundMessage,
  SessionOutboundMessage,
  Skill,
  SkillCreateInput,
  SkillUpdateInput,
  Team,
  TeamCreateInput,
  TeamUpdateInput,
} from "@getpaseo/protocol/messages";

import type {
  ApplyLarkBotOptions,
  AddLarkDirectoryPrivateUserOptions,
  BytedcliLarkAuthRequestOptions,
  CreateLarkDirectoryUserOptions,
  ApproveLarkPairingOptions,
  AssistantRequestOptions,
  ClearLarkDirectoryFirstMessagesOptions,
  ConfigureLarkChannelOptions,
  CreateLarkReminderOptions,
  CreateLarkSubstituteModeOptions,
  CreateLarkGroupMessageProcessorOptions,
  CreateAssistantOptions,
  DeleteAssistantOptions,
  DeleteLarkBotOptions,
  DeleteLarkReminderOptions,
  DeleteLarkSubstituteModeOptions,
  DeleteLarkSubstituteTasksOptions,
  DeleteLarkGroupMessageProcessorOptions,
  DeleteLarkGroupMessageProcessorTasksOptions,
  GetLarkBotApplicationOptions,
  GetLarkAnswerEvaluationOptions,
  GetLarkHandoffOptions,
  LarkLaneQueryOptions,
  ListLarkSubstituteTasksOptions,
  ListLarkGroupMessageProcessorTasksOptions,
  LarkChannelRequestOptions,
  MutateLarkRelayQueueInput,
  MutateLarkRelayQueueResponse,
  LarkUserOAuthCompleteOptions,
  LarkUserOAuthDisconnectOptions,
  LarkUserOAuthGetStatusOptions,
  LarkUserOAuthVerifyOptions,
  LarkUserOAuthStartOptions,
  RejectLarkPairingOptions,
  ReplyLarkSubstituteOptions,
  ResolveLarkDirectoryChatsOptions,
  ResolveLarkDirectoryUserOptions,
  ResolveLarkDirectoryUsersOptions,
  ScanLarkDirectoryPrivateUsersOptions,
  ScanLarkDirectoryGroupUsersOptions,
  DeleteLarkDirectoryUsersOptions,
  UpdateLarkDirectoryUserOptions,
  RevokeLarkUserOptions,
  SetLarkChannelEnabledOptions,
  SetLarkReminderEnabledOptions,
  SetLarkLanePolicyOptions,
  SetLarkSubstituteModeEnabledOptions,
  PauseLarkSubstituteTasksOptions,
  RetryLarkSubstituteTasksOptions,
  ScanLarkSubstituteTasksOptions,
  ScanLarkGroupMessageProcessorTasksOptions,
  UpdateAssistantOptions,
  UpdateLarkReminderOptions,
  UpdateLarkSubstituteModeOptions,
  UpdateLarkGroupMessageProcessorOptions,
  SetLarkGroupMessageProcessorEnabledOptions,
  PauseLarkGroupMessageProcessorTasksOptions,
  RetryLarkGroupMessageProcessorTasksOptions,
  GetWecomConfigOptions,
  SetWecomConfigOptions,
} from "./daemon-client.js";
import type { CloudKnowledgeScope } from "@getpaseo/protocol/knowledge/cloud-cache-rpc-schemas";
import { LarkUserIdentityRpcClient } from "./lark-user-identity-rpc-client.js";
import {
  LarkCommandRpcClient,
  type LarkCommandRequestOptions,
  type ListLarkCommandsOptions,
  type ListLarkCommandExecutionsOptions,
  type LarkCommandExecutionRequestOptions,
} from "./lark-command-rpc-client.js";
import type {
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import {
  LarkVoiceSummaryRpcClient,
  type ListLarkVoiceSummariesOptions,
  type LarkVoiceSummaryRequestOptions,
} from "./lark-voice-summary-rpc-client.js";
import {
  MiniappContactRpcClient,
  type MiniappContactRequestOptions,
} from "./miniapp-contact-rpc-client.js";
import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import {
  manageLarkWorkbench,
  type LarkWorkbenchRequestOptions,
} from "./lark-workbench-rpc-client.js";
import type { LarkWorkbenchAction } from "@getpaseo/protocol/channel/lark/workbench-types";

type ResponsePayload<TType extends SessionOutboundMessage["type"]> =
  Extract<SessionOutboundMessage, { type: TType }> extends { payload: infer TPayload }
    ? TPayload
    : never;

// 90s production steer + 60s startup + 10s preparation, including serialization wait.
export const LARK_RELAY_DISPATCH_TIMEOUT_MS = 90_000 + 60_000 + 10_000;
export const LARK_RELAY_MUTATION_RPC_TIMEOUT_MS = LARK_RELAY_DISPATCH_TIMEOUT_MS + 20_000;

export type FeatureRpcRequest = (params: {
  requestId?: string;
  message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
  responseType: Extract<SessionOutboundMessage, { payload: { requestId: string } }>["type"];
  timeout?: number;
  signal?: AbortSignal;
}) => Promise<unknown>;

export class DaemonResourceRpcClient {
  constructor(private readonly sendRequest: FeatureRpcRequest) {}
  manageLarkWorkbench(action: LarkWorkbenchAction, options?: LarkWorkbenchRequestOptions) {
    return manageLarkWorkbench(this.sendRequest, action, options);
  }
  reviewLarkSubstituteTask(
    modeId: string,
    taskId: string,
    decision: "save" | "send" | "discard",
    body?: string,
  ) {
    return this.request({
      message: {
        type: "channel.lark.substitute_task.review.request",
        modeId,
        taskId,
        decision,
        body,
      },
      responseType: "channel.lark.substitute_task.review.response",
      timeout: 60000,
    });
  }
  manageLarkUserIdentity(
    action: LarkUserIdentityAction,
    options?: import("./lark-user-identity-rpc-client.js").LarkUserIdentityRequestOptions,
  ) {
    return new LarkUserIdentityRpcClient(this.sendRequest).manage(action, options);
  }

  async archiveProject(projectId: string, requestId?: string) {
    const payload = await this.request({
      requestId,
      message: { type: "project.archive.request", projectId },
      responseType: "project.archive.response",
    });
    if (!payload.accepted) throw new Error(payload.error ?? "Project 归档失败");
    return payload;
  }

  async restoreProject(projectId: string, requestId?: string) {
    const payload = await this.request({
      requestId,
      message: { type: "project.restore.request", projectId },
      responseType: "project.restore.response",
    });
    if (!payload.accepted) throw new Error(payload.error ?? "Project 恢复失败");
    return payload;
  }

  listMiniappContacts(options?: MiniappContactRequestOptions) {
    return new MiniappContactRpcClient(this.sendRequest).list(options);
  }
  createMiniappContact(input: MiniappContactInput) {
    return new MiniappContactRpcClient(this.sendRequest).create(input);
  }
  updateMiniappContact(id: string, input: MiniappContactInput) {
    return new MiniappContactRpcClient(this.sendRequest).update(id, input);
  }
  deleteMiniappContacts(ids: string[]) {
    return new MiniappContactRpcClient(this.sendRequest).deleteMany(ids);
  }

  listLarkVoiceSummaries(options?: ListLarkVoiceSummariesOptions) {
    return new LarkVoiceSummaryRpcClient(this.sendRequest).list(options);
  }

  listLarkCommands(options?: ListLarkCommandsOptions) {
    return new LarkCommandRpcClient(this.sendRequest).list(options);
  }
  createLarkCommand(config: LarkCommandConfigCreateInput, options?: LarkCommandRequestOptions) {
    return new LarkCommandRpcClient(this.sendRequest).create(config, options);
  }
  updateLarkCommand(
    id: string,
    config: LarkCommandConfigUpdateInput,
    options?: LarkCommandRequestOptions,
  ) {
    return new LarkCommandRpcClient(this.sendRequest).update(id, config, options);
  }
  deleteLarkCommand(id: string, options?: LarkCommandRequestOptions) {
    return new LarkCommandRpcClient(this.sendRequest).delete(id, options);
  }
  listLarkCommandExecutions(options?: ListLarkCommandExecutionsOptions) {
    return new LarkCommandRpcClient(this.sendRequest).listExecutions(options);
  }
  pauseLarkCommandExecutions(executionIds: string[], options?: LarkCommandExecutionRequestOptions) {
    return new LarkCommandRpcClient(this.sendRequest).pauseExecutions(executionIds, options);
  }
  deleteLarkCommandExecutions(
    executionIds: string[],
    options?: LarkCommandExecutionRequestOptions,
  ) {
    return new LarkCommandRpcClient(this.sendRequest).deleteExecutions(executionIds, options);
  }

  getLarkVoiceSummary(actionId: string, options?: LarkVoiceSummaryRequestOptions) {
    return new LarkVoiceSummaryRpcClient(this.sendRequest).get(actionId, options);
  }

  cancelLarkVoiceSummary(actionId: string, options?: LarkVoiceSummaryRequestOptions) {
    return new LarkVoiceSummaryRpcClient(this.sendRequest).cancel(actionId, options);
  }

  private request<TType extends Parameters<FeatureRpcRequest>[0]["responseType"]>(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TType;
    timeout?: number;
  }): Promise<ResponsePayload<TType>> {
    return this.sendRequest(params) as Promise<ResponsePayload<TType>>;
  }

  getBytedcliLarkAuthStatus(options: BytedcliLarkAuthRequestOptions = {}) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.bytedcli_lark_auth.status.request" },
      responseType: "daemon.bytedcli_lark_auth.status.response",
    });
  }

  startBytedcliLarkAuthorization(options: BytedcliLarkAuthRequestOptions = {}) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.bytedcli_lark_auth.start.request" },
      responseType: "daemon.bytedcli_lark_auth.start.response",
    });
  }

  verifyBytedcliLarkAuthorization(options: BytedcliLarkAuthRequestOptions = {}) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.bytedcli_lark_auth.verify.request" },
      responseType: "daemon.bytedcli_lark_auth.verify.response",
    });
  }

  listCliLoginProfiles(options: { requestId?: string } = {}) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.cli_login_profiles.list.request" },
      responseType: "daemon.cli_login_profiles.list.response",
    });
  }

  saveCliLoginProfile(profile: CliLoginProfile, options: { requestId?: string } = {}) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.cli_login_profile.save.request", profile },
      responseType: "daemon.cli_login_profile.save.response",
    });
  }

  deleteCliLoginProfile(id: string, options: { requestId?: string } = {}) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.cli_login_profile.delete.request", id },
      responseType: "daemon.cli_login_profile.delete.response",
    });
  }

  runCliLoginProfile(
    id: string,
    operation: "status" | "login" | "refresh" | "credential",
    options: { requestId?: string } = {},
  ) {
    return this.request({
      requestId: options.requestId,
      message: { type: "daemon.cli_login_profile.run.request", id, operation },
      responseType: "daemon.cli_login_profile.run.response",
    });
  }

  listAssistants(options?: AssistantRequestOptions) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "assistant.list.request" },
      responseType: "assistant.list.response",
    });
  }

  createAssistant(options: CreateAssistantOptions) {
    const { requestId, ...assistant } = options;
    return this.request({
      requestId,
      message: { type: "assistant.create.request", assistant },
      responseType: "assistant.create.response",
    });
  }

  updateAssistant(options: UpdateAssistantOptions) {
    const { requestId, ...assistant } = options;
    return this.request({
      requestId,
      message: { type: "assistant.update.request", assistant },
      responseType: "assistant.update.response",
    });
  }

  deleteAssistant(options: DeleteAssistantOptions) {
    return this.request({
      requestId: options.requestId,
      message: { type: "assistant.delete.request", id: options.id },
      responseType: "assistant.delete.response",
    });
  }

  getMemoryState(options?: { requestId?: string }) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "memory.get_state.request" },
      responseType: "memory.get_state.response",
    });
  }

  updateMemoryState(update: PaseoMemoryUpdateInput, options?: { requestId?: string }) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "memory.update_state.request", update },
      responseType: "memory.update_state.response",
    });
  }

  clearMemory(options?: { requestId?: string }) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "memory.clear.request" },
      responseType: "memory.clear.response",
    });
  }

  getMemorySyncSnapshot(options?: { requestId?: string; selection?: PaseoMemorySyncSelection }) {
    return this.request({
      requestId: options?.requestId,
      message: {
        type: "memory.get_sync_snapshot.request",
        ...(options?.selection ? { selection: options.selection } : {}),
      },
      responseType: "memory.get_sync_snapshot.response",
    });
  }

  mergeMemorySyncSnapshot(snapshot: PaseoMemorySyncSnapshot, options?: { requestId?: string }) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "memory.merge_sync_snapshot.request", snapshot },
      responseType: "memory.merge_sync_snapshot.response",
    });
  }

  cacheCloudDocument(options: {
    scope: CloudKnowledgeScope;
    projectId?: string;
    assistantId?: string;
    source: string;
    force?: boolean;
    requestId?: string;
  }) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "knowledge.cloud_document.cache.request",
        scope: options.scope,
        projectId: options.projectId,
        assistantId: options.assistantId,
        source: options.source,
        force: options.force,
      },
      responseType: "knowledge.cloud_document.cache.response",
      timeout: 90_000,
    });
  }

  getCloudDocumentCacheStatus(options: {
    scope: CloudKnowledgeScope;
    projectId?: string;
    assistantId?: string;
    source: string;
    requestId?: string;
  }) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "knowledge.cloud_document.get_status.request",
        scope: options.scope,
        projectId: options.projectId,
        assistantId: options.assistantId,
        source: options.source,
      },
      responseType: "knowledge.cloud_document.get_status.response",
    });
  }

  exportLocalResource(options: { path: string; requestId?: string }) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "resource_sync.local.export.request",
        path: options.path,
      },
      responseType: "resource_sync.local.export.response",
      timeout: 120_000,
    });
  }

  applyLocalResource(options: {
    path: string;
    snapshot: LocalResourceSnapshot;
    missingPolicy: LocalResourceMissingPolicy;
    existingPolicy: LocalResourceExistingPolicy;
    sourceLabel?: string;
    requestId?: string;
  }) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "resource_sync.local.apply.request",
        path: options.path,
        snapshot: options.snapshot,
        missingPolicy: options.missingPolicy,
        existingPolicy: options.existingPolicy,
        sourceLabel: options.sourceLabel,
      },
      responseType: "resource_sync.local.apply.response",
      timeout: 120_000,
    });
  }

  translateReasoning(options: { agentId: string; text: string; requestId?: string }) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "reasoning.translate.request",
        agentId: options.agentId,
        text: options.text,
      },
      responseType: "reasoning.translate.response",
      timeout: 180_000,
    });
  }

  async listTeams(): Promise<{ teams: Team[]; error: string | null }> {
    const result = await this.request({
      message: { type: "team.list.request" },
      responseType: "team.list.response",
    });
    return { teams: result.teams, error: result.error };
  }

  async createTeam(input: TeamCreateInput): Promise<{ team: Team | null; error: string | null }> {
    const result = await this.request({
      message: { type: "team.create.request", team: input },
      responseType: "team.create.response",
    });
    return { team: result.team, error: result.error };
  }

  async updateTeam(input: TeamUpdateInput): Promise<{ team: Team | null; error: string | null }> {
    const result = await this.request({
      message: { type: "team.update.request", team: input },
      responseType: "team.update.response",
    });
    return { team: result.team, error: result.error };
  }

  async deleteTeam(id: string): Promise<{ ok: boolean; error: string | null }> {
    const result = await this.request({
      message: { type: "team.delete.request", id },
      responseType: "team.delete.response",
    });
    return { ok: result.ok, error: result.error };
  }

  async listMcpServers(options?: {
    refresh?: boolean;
  }): Promise<{ servers: McpServer[]; error: string | null }> {
    const result = await this.request({
      message: { type: "mcp.list.request", refresh: options?.refresh },
      responseType: "mcp.list.response",
    });
    return { servers: result.servers, error: result.error };
  }

  async createMcpServer(
    input: McpServerCreateInput,
  ): Promise<{ server: McpServer | null; error: string | null }> {
    const result = await this.request({
      message: { type: "mcp.create.request", server: input },
      responseType: "mcp.create.response",
    });
    return { server: result.server, error: result.error };
  }

  async updateMcpServer(
    input: McpServerUpdateInput,
  ): Promise<{ server: McpServer | null; error: string | null }> {
    const result = await this.request({
      message: { type: "mcp.update.request", server: input },
      responseType: "mcp.update.response",
    });
    return { server: result.server, error: result.error };
  }

  async deleteMcpServer(id: string): Promise<{ ok: boolean; error: string | null }> {
    const result = await this.request({
      message: { type: "mcp.delete.request", id },
      responseType: "mcp.delete.response",
    });
    return { ok: result.ok, error: result.error };
  }

  async testMcpServerConnection(id: string): Promise<{
    status: "connected" | "error";
    tools?: { name: string; description?: string }[];
    error: string | null;
  }> {
    const result = await this.request({
      message: { type: "mcp.test_connection.request", id },
      responseType: "mcp.test_connection.response",
    });
    return { status: result.status, tools: result.tools, error: result.error };
  }

  async listSkills(options?: {
    refresh?: boolean;
  }): Promise<{ skills: Skill[]; error: string | null }> {
    const result = await this.request({
      message: { type: "skill.list.request", refresh: options?.refresh },
      responseType: "skill.list.response",
    });
    return { skills: result.skills, error: result.error };
  }

  async createSkill(
    input: SkillCreateInput,
  ): Promise<{ skill: Skill | null; error: string | null }> {
    const result = await this.request({
      message: { type: "skill.create.request", skill: input },
      responseType: "skill.create.response",
    });
    return { skill: result.skill, error: result.error };
  }

  async updateSkill(
    input: SkillUpdateInput,
  ): Promise<{ skill: Skill | null; error: string | null }> {
    const result = await this.request({
      message: { type: "skill.update.request", skill: input },
      responseType: "skill.update.response",
    });
    return { skill: result.skill, error: result.error };
  }

  async deleteSkill(id: string): Promise<{ ok: boolean; error: string | null }> {
    const result = await this.request({
      message: { type: "skill.delete.request", id },
      responseType: "skill.delete.response",
    });
    return { ok: result.ok, error: result.error };
  }

  async listUnifiedPlugins(options?: {
    refresh?: boolean;
  }): Promise<PluginState & { error: string | null }> {
    return (await this.request({
      message: { type: "plugin.list.request", refresh: options?.refresh },
      responseType: "plugin.list.response",
    })) as PluginState & { error: string | null };
  }

  async addPluginMarketplace(path: string): Promise<
    PluginState & {
      marketplace: PluginMarketplaceSummary | null;
      error: string | null;
    }
  > {
    const result = await this.request({
      message: { type: "plugin.marketplace.add.request", path },
      responseType: "plugin.marketplace.add.response",
    });
    return {
      marketplace: result.marketplace,
      plugins: result.plugins,
      marketplaces: result.marketplaces,
      error: result.error,
    };
  }

  async removePluginMarketplace(
    marketplaceId: string,
  ): Promise<PluginState & { ok: boolean; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.marketplace.remove.request", marketplaceId },
      responseType: "plugin.marketplace.remove.response",
    });
    return {
      ok: result.ok,
      plugins: result.plugins,
      marketplaces: result.marketplaces,
      error: result.error,
    };
  }

  async installPlugin(source: PluginInstallSource): Promise<{
    plugin: PluginSummary | null;
    state: PluginState;
    error: string | null;
  }> {
    const result = await this.request({
      message: { type: "plugin.install.request", source },
      responseType: "plugin.install.response",
    });
    return { plugin: result.plugin, state: result.state, error: result.error };
  }

  async setPluginEnabled(
    pluginId: string,
    enabled: boolean,
  ): Promise<{ plugin: PluginSummary | null; state: PluginState; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.set_enabled.request", pluginId, enabled },
      responseType: "plugin.set_enabled.response",
    });
    return { plugin: result.plugin, state: result.state, error: result.error };
  }

  async uninstallPlugin(
    pluginId: string,
  ): Promise<PluginState & { ok: boolean; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.uninstall.request", pluginId },
      responseType: "plugin.uninstall.response",
    });
    return {
      ok: result.ok,
      plugins: result.plugins,
      marketplaces: result.marketplaces,
      error: result.error,
    };
  }

  async getPluginApp(
    pluginId: string,
    appId: string,
    projectId: string,
  ): Promise<{ app: PluginAppState | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.get.request", pluginId, appId, projectId },
      responseType: "plugin.app.get.response",
    });
    return { app: result.app, error: result.error };
  }

  async getPluginAppHtmlPreview(input: {
    pluginId: string;
    appId: string;
    projectId: string;
  }): Promise<{ html: string | null; htmlPath: string | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.html-preview.get.request", ...input },
      responseType: "plugin.app.html-preview.get.response",
    });
    return { html: result.html, htmlPath: result.htmlPath, error: result.error };
  }

  async configurePluginApp(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    defaultAgent: PluginAppDefaultAgent;
    data?: Record<string, unknown>;
    credentials?: Record<string, string>;
  }): Promise<{ app: PluginAppState | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.configure.request", ...input },
      responseType: "plugin.app.configure.response",
    });
    return { app: result.app, error: result.error };
  }

  async enqueueAlertTroubleshooterRecord(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    uniqueId?: string;
    resultId?: string;
  }): Promise<{
    queued: boolean;
    uniqueId: string;
    resultId: string | null;
    error: string | null;
  }> {
    return this.request({
      message: { type: "plugin.alert_troubleshooter.enqueue_record.request", ...input },
      responseType: "plugin.alert_troubleshooter.enqueue_record.response",
    });
  }

  async scanAlertTroubleshooterNow(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    lookbackMinutes: number;
    excludeRecentMinutes: number;
  }) {
    return this.request({
      message: { type: "plugin.alert_troubleshooter.scan_now.request", ...input },
      responseType: "plugin.alert_troubleshooter.scan_now.response",
    });
  }

  async listAlertTroubleshooterTasks(input: {
    pluginId: string;
    appId: string;
    projectId: string;
  }) {
    return this.request({
      message: { type: "plugin.alert_troubleshooter.task.list.request", ...input },
      responseType: "plugin.alert_troubleshooter.task.list.response",
    });
  }

  async inspectAlertTroubleshooterTask(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    taskId: string;
    validateResource?: boolean;
  }) {
    return this.request({
      message: { type: "plugin.alert_troubleshooter.task.inspect.request", ...input },
      responseType: "plugin.alert_troubleshooter.task.inspect.response",
      timeout: 40_000,
    });
  }

  async pauseAlertTroubleshooterTasks(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    taskIds: string[];
  }) {
    return this.request({
      message: { type: "plugin.alert_troubleshooter.task.pause.request", ...input },
      responseType: "plugin.alert_troubleshooter.task.pause.response",
    });
  }

  async deleteAlertTroubleshooterTasks(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    taskIds: string[];
  }) {
    return this.request({
      message: { type: "plugin.alert_troubleshooter.task.delete.request", ...input },
      responseType: "plugin.alert_troubleshooter.task.delete.response",
    });
  }

  async listPluginAppProjects(
    pluginId: string,
    appId: string,
  ): Promise<{ projects: PluginAppState[]; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.project.list.request", pluginId, appId },
      responseType: "plugin.app.project.list.response",
    });
    return { projects: result.projects, error: result.error };
  }

  async copyPluginAppProject(input: {
    pluginId: string;
    appId: string;
    sourceProjectId: string;
    targetProjectId: string;
  }): Promise<{ app: PluginAppState | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.project.copy.request", ...input },
      responseType: "plugin.app.project.copy.response",
    });
    return { app: result.app, error: result.error };
  }

  async deletePluginAppProject(input: {
    pluginId: string;
    appId: string;
    projectId: string;
  }): Promise<{ projectId: string; deleted: boolean; error: string | null }> {
    return this.request({
      message: { type: "plugin.app.project.delete.request", ...input },
      responseType: "plugin.app.project.delete.response",
    });
  }

  async generatePluginApp(
    pluginId: string,
    appId: string,
    projectId: string,
    prompt: string,
  ): Promise<{ app: PluginAppState | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.generate.request", pluginId, appId, projectId, prompt },
      responseType: "plugin.app.generate.response",
      timeout: 180_000,
    });
    return { app: result.app, error: result.error };
  }

  async submitPluginAppAction(input: {
    pluginId: string;
    appId: string;
    projectId: string;
    componentId: string;
    form: Record<string, unknown>;
  }): Promise<{ job: PluginHttpJob | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.action.submit.request", ...input },
      responseType: "plugin.app.action.submit.response",
    });
    return { job: result.job, error: result.error };
  }

  async submitPluginHttpService(input: {
    pluginId: string;
    serviceName: string;
    input: unknown;
  }): Promise<{ job: PluginHttpJob | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.http.submit.request", ...input },
      responseType: "plugin.http.submit.response",
    });
    return { job: result.job, error: result.error };
  }

  async getPluginAppJob(
    processId: string,
  ): Promise<{ job: PluginHttpJob | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.job.get.request", processId },
      responseType: "plugin.app.job.get.response",
    });
    return { job: result.job, error: result.error };
  }

  async listPluginAppJobs(options: {
    pluginId?: string;
    serviceName?: string;
    projectId?: string;
    limit?: number;
    filters?: {
      statuses?: PluginHttpJobStatus[];
      listenerId?: string;
      routeId?: string;
      createdBefore?: string;
      createdAfter?: string;
    };
  }): Promise<{ jobs: PluginHttpJob[]; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.job.list.request", ...options },
      responseType: "plugin.app.job.list.response",
    });
    return { jobs: result.jobs, error: result.error };
  }

  async updatePluginAppJob(
    processId: string,
    input: unknown,
  ): Promise<{ job: PluginHttpJob | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.job.update.request", processId, input },
      responseType: "plugin.app.job.update.response",
    });
    return { job: result.job, error: result.error };
  }

  async createPluginAppJobDraft(input: {
    pluginId: string;
    serviceName: string;
    projectId: string;
    input: unknown;
  }): Promise<{ job: PluginHttpJob | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.job.draft.create.request", ...input },
      responseType: "plugin.app.job.draft.create.response",
    });
    return { job: result.job, error: result.error };
  }

  async startPluginAppJob(
    processId: string,
  ): Promise<{ job: PluginHttpJob | null; error: string | null }> {
    const result = await this.request({
      message: { type: "plugin.app.job.start.request", processId },
      responseType: "plugin.app.job.start.response",
    });
    return { job: result.job, error: result.error };
  }

  async deletePluginAppJob(
    processId: string,
  ): Promise<{ processId: string; deleted: boolean; error: string | null }> {
    return this.request({
      message: { type: "plugin.app.job.delete.request", processId },
      responseType: "plugin.app.job.delete.response",
    });
  }

  async getPluginHttpConfig(pluginId: string, projectId: string) {
    return this.request({
      message: { type: "plugin.http.config.get.request", pluginId, projectId },
      responseType: "plugin.http.config.get.response",
    });
  }

  async savePluginHttpConfig(config: Omit<PluginHttpProjectConfig, "updatedAt">) {
    return this.request({
      message: { type: "plugin.http.config.save.request", config },
      responseType: "plugin.http.config.save.response",
    });
  }

  async getPluginHttpLocalAddresses() {
    return this.request({
      message: { type: "plugin.http.local_addresses.get.request" },
      responseType: "plugin.http.local_addresses.get.response",
    });
  }

  async testPluginHttpRoute(input: {
    pluginId: string;
    projectId: string;
    listenerId: string;
    target: PluginHttpTestTarget;
    body?: Record<string, unknown>;
  }) {
    return this.request({
      message: { type: "plugin.http.test.request", ...input },
      responseType: "plugin.http.test.response",
      timeout: 15_000,
    });
  }

  async deletePluginHttpJobs(processIds: string[]) {
    return this.request({
      message: { type: "plugin.http.job.delete_many.request", processIds },
      responseType: "plugin.http.job.delete_many.response",
    });
  }

  async cleanupPluginHttpJobs(pluginId: string, projectId: string) {
    return this.request({
      message: { type: "plugin.http.job.cleanup.request", pluginId, projectId },
      responseType: "plugin.http.job.cleanup.response",
    });
  }

  getLarkChannelStatus(options?: LarkChannelRequestOptions) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "channel.lark.get_status.request" },
      responseType: "channel.lark.get_status.response",
    });
  }

  mutateLarkRelayQueue(input: MutateLarkRelayQueueInput): Promise<MutateLarkRelayQueueResponse> {
    return this.request({
      requestId: input.requestId,
      message: {
        type: "channel.lark.queue.mutate.request",
        agentId: input.agentId,
        action: input.action,
      },
      responseType: "channel.lark.queue.mutate.response",
      timeout: LARK_RELAY_MUTATION_RPC_TIMEOUT_MS,
    });
  }

  getWecomConfig(options?: GetWecomConfigOptions) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "channel.wecom.get_config.request" },
      responseType: "channel.wecom.get_config.response",
    });
  }

  setWecomConfig(options: SetWecomConfigOptions) {
    const { requestId, ...messageOptions } = options;
    return this.request({
      requestId,
      message: { type: "channel.wecom.set_config.request", ...messageOptions },
      responseType: "channel.wecom.set_config.response",
    });
  }

  applyLarkBot(options: ApplyLarkBotOptions = {}) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.apply_bot.request",
        name: options.name,
        appId: options.appId,
        botId: options.botId,
      },
      responseType: "channel.lark.apply_bot.response",
    });
  }

  getLarkBotApplication(options: GetLarkBotApplicationOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.get_bot_application.request",
        applicationId: options.applicationId,
      },
      responseType: "channel.lark.get_bot_application.response",
    });
  }

  configureLarkChannel(options: ConfigureLarkChannelOptions) {
    const { requestId, ...messageOptions } = options;
    return this.request({
      requestId,
      message: { type: "channel.lark.configure.request", ...messageOptions },
      responseType: "channel.lark.configure.response",
    });
  }

  testLarkChannel(options?: LarkChannelRequestOptions) {
    return this.request({
      requestId: options?.requestId,
      message: { type: "channel.lark.test_connection.request", botId: options?.botId },
      responseType: "channel.lark.test_connection.response",
    });
  }

  deleteLarkChannelBot(options: DeleteLarkBotOptions) {
    return this.request({
      requestId: options.requestId,
      message: { type: "channel.lark.delete_bot.request", botId: options.botId },
      responseType: "channel.lark.delete_bot.response",
    });
  }

  setLarkChannelEnabled(options: SetLarkChannelEnabledOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.set_enabled.request",
        botId: options.botId,
        enabled: options.enabled,
      },
      responseType: "channel.lark.set_enabled.response",
    });
  }

  approveLarkPairing(options: ApproveLarkPairingOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.approve_pairing.request",
        botId: options.botId,
        code: options.code,
      },
      responseType: "channel.lark.approve_pairing.response",
    });
  }

  rejectLarkPairing(options: RejectLarkPairingOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.reject_pairing.request",
        botId: options.botId,
        code: options.code,
      },
      responseType: "channel.lark.reject_pairing.response",
    });
  }

  revokeLarkUser(options: RevokeLarkUserOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.revoke_user.request",
        botId: options.botId,
        userId: options.userId,
      },
      responseType: "channel.lark.revoke_user.response",
    });
  }

  resolveLarkDirectoryUsers(options: ResolveLarkDirectoryUsersOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.resolve_users.request",
        appId: options.appId,
        emails: options.emails,
      },
      responseType: "channel.lark.directory.resolve_users.response",
    });
  }

  resolveLarkDirectoryUser(options: ResolveLarkDirectoryUserOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.resolve_user.request",
        appId: options.appId,
        openId: options.openId,
      },
      responseType: "channel.lark.directory.resolve_user.response",
    });
  }

  resolveLarkDirectoryChats(options: ResolveLarkDirectoryChatsOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.resolve_chats.request",
        appId: options.appId,
        query: options.query,
      },
      responseType: "channel.lark.directory.resolve_chats.response",
    });
  }

  updateLarkDirectoryUser(options: UpdateLarkDirectoryUserOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.update_user.request",
        appId: options.appId,
        openId: options.openId,
        displayName: options.displayName,
        email: options.email,
      },
      responseType: "channel.lark.directory.update_user.response",
    });
  }

  createLarkDirectoryUser(options: CreateLarkDirectoryUserOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.create_user.request",
        appId: options.appId,
        openId: options.openId,
        displayName: options.displayName,
        email: options.email,
      },
      responseType: "channel.lark.directory.create_user.response",
    });
  }

  deleteLarkDirectoryUsers(options: DeleteLarkDirectoryUsersOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.delete_users.request",
        appId: options.appId,
        openIds: options.openIds,
      },
      responseType: "channel.lark.directory.delete_users.response",
    });
  }

  clearLarkDirectoryFirstMessages(options: ClearLarkDirectoryFirstMessagesOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.clear_first_messages.request",
        appId: options.appId,
      },
      responseType: "channel.lark.directory.clear_first_messages.response",
    });
  }

  scanLarkDirectoryPrivateUsers(options: ScanLarkDirectoryPrivateUsersOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.scan_private_users.request",
        appId: options.appId,
        lookbackMinutes: options.lookbackMinutes,
        ...(options.startTime == null ? {} : { startTime: options.startTime }),
        ...(options.endTime == null ? {} : { endTime: options.endTime }),
      },
      responseType: "channel.lark.directory.scan_private_users.response",
    });
  }

  scanLarkDirectoryGroupUsers(options: ScanLarkDirectoryGroupUsersOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.scan_group_users.request",
        appId: options.appId,
        chatId: options.chatId,
        lookbackMinutes: options.lookbackMinutes,
        ...(options.startTime == null ? {} : { startTime: options.startTime }),
        ...(options.endTime == null ? {} : { endTime: options.endTime }),
      },
      responseType: "channel.lark.directory.scan_group_users.response",
    });
  }

  addLarkDirectoryPrivateUser(options: AddLarkDirectoryPrivateUserOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.directory.add_private_user.request",
        appId: options.appId,
        openId: options.openId,
        displayName: options.displayName,
        firstMessageContent: options.firstMessageContent,
        firstMessageAt: options.firstMessageAt,
      },
      responseType: "channel.lark.directory.add_private_user.response",
    });
  }

  getLarkUserOAuthStatus(options: LarkUserOAuthGetStatusOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.user_oauth.get_status.request",
        appId: options.appId,
      },
      responseType: "channel.lark.user_oauth.get_status.response",
    });
  }

  verifyLarkUserOAuth(options: LarkUserOAuthVerifyOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.user_oauth.verify.request",
        appId: options.appId,
      },
      responseType: "channel.lark.user_oauth.verify.response",
    });
  }

  startLarkUserOAuth(options: LarkUserOAuthStartOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.user_oauth.start.request",
        appId: options.appId,
        redirectUri: options.redirectUri,
      },
      responseType: "channel.lark.user_oauth.start.response",
    });
  }

  completeLarkUserOAuth(options: LarkUserOAuthCompleteOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.user_oauth.complete.request",
        appId: options.appId,
        codeOrCallbackUrl: options.codeOrCallbackUrl,
        state: options.state,
      },
      responseType: "channel.lark.user_oauth.complete.response",
    });
  }

  disconnectLarkUserOAuth(options: LarkUserOAuthDisconnectOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.user_oauth.disconnect.request",
        appId: options.appId,
      },
      responseType: "channel.lark.user_oauth.disconnect.response",
    });
  }

  listLarkReminders(requestId?: string) {
    return this.request({
      requestId,
      message: { type: "channel.lark.reminder.list.request" },
      responseType: "channel.lark.reminder.list.response",
    });
  }

  createLarkReminder(options: CreateLarkReminderOptions) {
    const { requestId, ...reminder } = options;
    return this.request({
      requestId,
      message: { type: "channel.lark.reminder.create.request", ...reminder },
      responseType: "channel.lark.reminder.create.response",
    });
  }

  updateLarkReminder(options: UpdateLarkReminderOptions) {
    const { requestId, ...reminder } = options;
    return this.request({
      requestId,
      message: { type: "channel.lark.reminder.update.request", ...reminder },
      responseType: "channel.lark.reminder.update.response",
    });
  }

  setLarkReminderEnabled(options: SetLarkReminderEnabledOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.reminder.set_enabled.request",
        reminderId: options.reminderId,
        enabled: options.enabled,
      },
      responseType: "channel.lark.reminder.set_enabled.response",
    });
  }

  deleteLarkReminder(options: DeleteLarkReminderOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.reminder.delete.request",
        reminderId: options.reminderId,
      },
      responseType: "channel.lark.reminder.delete.response",
    });
  }

  listLarkAnswerEvaluations(requestId?: string) {
    return this.request({
      requestId,
      message: { type: "channel.lark.evaluation.list.request" },
      responseType: "channel.lark.evaluation.list.response",
    });
  }

  getLarkAnswerEvaluation(options: GetLarkAnswerEvaluationOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.evaluation.get.request",
        carrierId: options.carrierId,
      },
      responseType: "channel.lark.evaluation.get.response",
    });
  }

  listLarkHandoffs(requestId?: string) {
    return this.request({
      requestId,
      message: { type: "channel.lark.handoff.list.request" },
      responseType: "channel.lark.handoff.list.response",
    });
  }

  getLarkHandoff(options: GetLarkHandoffOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.handoff.get.request",
        handoffId: options.handoffId,
      },
      responseType: "channel.lark.handoff.get.response",
    });
  }

  getLarkLanePolicy(options: LarkLaneQueryOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.lane.get_policy.request",
        botId: options.botId,
        chatId: options.chatId,
      },
      responseType: "channel.lark.lane.get_policy.response",
    });
  }

  setLarkLanePolicy(options: SetLarkLanePolicyOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.lane.set_policy.request",
        botId: options.botId,
        chatId: options.chatId,
        policy: options.policy,
        directoryPolicy: options.directoryPolicy,
      },
      responseType: "channel.lark.lane.set_policy.response",
    });
  }

  listLarkLaneBindings(options: LarkLaneQueryOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.lane.list_bindings.request",
        botId: options.botId,
        chatId: options.chatId,
      },
      responseType: "channel.lark.lane.list_bindings.response",
    });
  }

  listLarkSubstituteModes(requestId?: string) {
    return this.request({
      requestId,
      message: { type: "channel.lark.substitute.list.request" },
      responseType: "channel.lark.substitute.list.response",
    });
  }

  refreshLarkSubstituteModes(requestId?: string) {
    return this.request({
      requestId,
      message: { type: "channel.lark.substitute.refresh.request" },
      responseType: "channel.lark.substitute.refresh.response",
    });
  }

  createLarkSubstituteMode(options: CreateLarkSubstituteModeOptions) {
    const { requestId, ...mode } = options;
    return this.request({
      requestId,
      message: { type: "channel.lark.substitute.create.request", mode },
      responseType: "channel.lark.substitute.create.response",
    });
  }

  updateLarkSubstituteMode(options: UpdateLarkSubstituteModeOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute.update.request",
        modeId: options.modeId,
        mode: options.mode,
      },
      responseType: "channel.lark.substitute.update.response",
    });
  }

  setLarkSubstituteModeEnabled(options: SetLarkSubstituteModeEnabledOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute.set_enabled.request",
        modeId: options.modeId,
        enabled: options.enabled,
      },
      responseType: "channel.lark.substitute.set_enabled.response",
    });
  }

  deleteLarkSubstituteMode(options: DeleteLarkSubstituteModeOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute.delete.request",
        modeId: options.modeId,
      },
      responseType: "channel.lark.substitute.delete.response",
    });
  }

  replyLarkSubstitute(options: ReplyLarkSubstituteOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute.reply.request",
        agentId: options.agentId,
        text: options.text,
      },
      responseType: "channel.lark.substitute.reply.response",
    });
  }

  listLarkSubstituteTasks(options?: string | ListLarkSubstituteTasksOptions) {
    const requestId = typeof options === "string" ? options : options?.requestId;
    const modeId = typeof options === "string" ? undefined : options?.modeId;
    return this.request({
      requestId,
      message: {
        type: "channel.lark.substitute_task.list.request",
        ...(modeId ? { modeId } : {}),
      },
      responseType: "channel.lark.substitute_task.list.response",
    });
  }

  scanLarkSubstituteTasks(options?: string | ScanLarkSubstituteTasksOptions) {
    const requestId = typeof options === "string" ? options : options?.requestId;
    const modeId = typeof options === "string" ? undefined : options?.modeId;
    const scanRange = typeof options === "string" ? undefined : options?.scanRange;
    const job =
      typeof options === "string"
        ? {}
        : {
            ...(options?.background ? { background: true } : {}),
            ...(options?.jobId ? { jobId: options.jobId } : {}),
            ...(options?.cancel ? { cancel: true } : {}),
          };
    return this.request({
      requestId,
      message: {
        type: "channel.lark.substitute_task.scan.request",
        ...(modeId ? { modeId } : {}),
        ...(scanRange ? { scanRange } : {}),
        ...job,
      },
      responseType: "channel.lark.substitute_task.scan.response",
    });
  }

  pauseLarkSubstituteTasks(options: PauseLarkSubstituteTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute_task.pause.request",
        ...(options.modeId ? { modeId: options.modeId } : {}),
        taskIds: options.taskIds,
      },
      responseType: "channel.lark.substitute_task.pause.response",
    });
  }

  retryLarkSubstituteTasks(options: RetryLarkSubstituteTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute_task.retry.request",
        ...(options.modeId ? { modeId: options.modeId } : {}),
        taskIds: options.taskIds,
      },
      responseType: "channel.lark.substitute_task.retry.response",
    });
  }

  deleteLarkSubstituteTasks(options: DeleteLarkSubstituteTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.substitute_task.delete.request",
        ...(options.modeId ? { modeId: options.modeId } : {}),
        taskIds: options.taskIds,
      },
      responseType: "channel.lark.substitute_task.delete.response",
    });
  }

  listLarkGroupMessageProcessors(requestId?: string) {
    return this.request({
      requestId,
      message: { type: "channel.lark.group_processor.list.request" },
      responseType: "channel.lark.group_processor.list.response",
    });
  }

  createLarkGroupMessageProcessor(options: CreateLarkGroupMessageProcessorOptions) {
    const { requestId, ...processor } = options;
    return this.request({
      requestId,
      message: { type: "channel.lark.group_processor.create.request", processor },
      responseType: "channel.lark.group_processor.create.response",
    });
  }

  updateLarkGroupMessageProcessor(options: UpdateLarkGroupMessageProcessorOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor.update.request",
        processorId: options.processorId,
        processor: options.processor,
      },
      responseType: "channel.lark.group_processor.update.response",
    });
  }

  setLarkGroupMessageProcessorEnabled(options: SetLarkGroupMessageProcessorEnabledOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor.set_enabled.request",
        processorId: options.processorId,
        enabled: options.enabled,
      },
      responseType: "channel.lark.group_processor.set_enabled.response",
    });
  }

  deleteLarkGroupMessageProcessor(options: DeleteLarkGroupMessageProcessorOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor.delete.request",
        processorId: options.processorId,
      },
      responseType: "channel.lark.group_processor.delete.response",
    });
  }

  listLarkGroupMessageProcessorTasks(options: ListLarkGroupMessageProcessorTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor_task.list.request",
        processorId: options.processorId,
      },
      responseType: "channel.lark.group_processor_task.list.response",
    });
  }

  scanLarkGroupMessageProcessorTasks(options: ScanLarkGroupMessageProcessorTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor_task.scan.request",
        processorId: options.processorId,
        ...(options.scanRange ? { scanRange: options.scanRange } : {}),
      },
      responseType: "channel.lark.group_processor_task.scan.response",
    });
  }

  pauseLarkGroupMessageProcessorTasks(options: PauseLarkGroupMessageProcessorTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor_task.pause.request",
        processorId: options.processorId,
        taskIds: options.taskIds,
      },
      responseType: "channel.lark.group_processor_task.pause.response",
    });
  }

  retryLarkGroupMessageProcessorTasks(options: RetryLarkGroupMessageProcessorTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor_task.retry.request",
        processorId: options.processorId,
        taskIds: options.taskIds,
      },
      responseType: "channel.lark.group_processor_task.retry.response",
    });
  }

  deleteLarkGroupMessageProcessorTasks(options: DeleteLarkGroupMessageProcessorTasksOptions) {
    return this.request({
      requestId: options.requestId,
      message: {
        type: "channel.lark.group_processor_task.delete.request",
        processorId: options.processorId,
        taskIds: options.taskIds,
      },
      responseType: "channel.lark.group_processor_task.delete.response",
    });
  }
}
