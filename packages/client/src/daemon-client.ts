export * from "./daemon-client-core.js";
import type {
  LarkCommandRequestOptions,
  ListLarkCommandsOptions,
  ListLarkCommandExecutionsOptions,
  LarkCommandExecutionRequestOptions,
} from "./lark-command-rpc-client.js";
import type {
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
export { PersonaRpcClient, type PersonaRequestOptions } from "./persona-rpc-client.js";
import { PersonaRpcClient, type PersonaRequestOptions } from "./persona-rpc-client.js";
import type { PersonaModule, PersonaJson } from "@getpaseo/protocol/persona-rpc";
import { DaemonClientCore, type DaemonClientConfig } from "./daemon-client-core.js";
import { strictProtocolCodec } from "./daemon-protocol-codec-strict.js";
import type {
  LarkLaneDirectoryPolicy,
  LarkLanePolicy,
  SessionOutboundMessage,
  WecomApplicationOptions,
  WecomManagementOperation,
  WecomManagementSnapshot,
} from "@getpaseo/protocol/messages";
import { WecomManagementRpcClient } from "./wecom-management-rpc-client.js";
import type { UsageQuery, MonthlyBudget } from "@getpaseo/protocol/usage/usage-messages";
import type {
  RunLivenessConfig,
  RunLivenessReminder,
} from "@getpaseo/protocol/run-liveness-messages";
import type { QueuedInputResources } from "@getpaseo/protocol/queued-input-messages";
import type {
  ExternalSessionAttachInput,
  ExternalSessionSendInput,
} from "@getpaseo/protocol/external-session/external-session-messages";
import { UsageRpcClient, type UsageRequestOptions } from "./usage-rpc-client.js";
import { UsageScopeRpcClient } from "./usage-scope-rpc-client.js";
import type { UsageScopeQuery } from "@getpaseo/protocol/usage/usage-scope-messages";
import { ModelApiRpcClient, type ModelApiRequestOptions } from "./model-api-rpc-client.js";
import {
  ExecutionProfileRpcClient,
  type ExecutionProfileRequestOptions,
} from "./execution-profile-rpc-client.js";
import { RunLivenessRpcClient, type RunLivenessRequestOptions } from "./run-liveness-rpc-client.js";
import {
  ConfirmedRecoveryRpcClient,
  type RecoveryRequestOptions,
  type RecoveryWaitOptions,
} from "./confirmed-recovery-rpc-client.js";
import { QueuedInputRpcClient, type QueuedInputRequestOptions } from "./queued-input-rpc-client.js";
import {
  ExternalSessionRpcClient,
  type ExternalSessionRequestOptions,
} from "./external-session-rpc-client.js";
import {
  type LarkVoiceSummaryRequestOptions,
  type ListLarkVoiceSummariesOptions,
} from "./lark-voice-summary-rpc-client.js";
import {
  WecomOnboardingRpcClient,
  type WecomApplicationRequestOptions,
  type WecomStatusRequestOptions,
} from "./wecom-onboarding-rpc-client.js";
export type {
  WecomApplicationRequestOptions,
  WecomStatusRequestOptions,
} from "./wecom-onboarding-rpc-client.js";

type WecomChannelGetConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.wecom.get_config.response" }
>["payload"];
type WecomChannelSetConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.wecom.set_config.response" }
>["payload"];
type LarkAnswerEvaluationListPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.evaluation.list.response" }
>["payload"];
type LarkAnswerEvaluationGetPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.evaluation.get.response" }
>["payload"];
type LarkHandoffListPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.handoff.list.response" }
>["payload"];
type LarkHandoffGetPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.handoff.get.response" }
>["payload"];
type LarkLaneGetPolicyPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.lane.get_policy.response" }
>["payload"];
type LarkLaneSetPolicyPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.lane.set_policy.response" }
>["payload"];
type LarkLaneListBindingsPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.lane.list_bindings.response" }
>["payload"];

export interface GetWecomConfigOptions {
  requestId?: string;
}
export interface SetWecomConfigOptions {
  botId?: string;
  secret?: string;
  enabled?: boolean;
  requestId?: string;
  name?: string;
  projectId?: string;
  provider?: string;
  model?: string;
  cwd?: string;
  allowedUsers?: string[];
}
export interface GetLarkAnswerEvaluationOptions {
  carrierId: string;
  requestId?: string;
}
export interface GetLarkHandoffOptions {
  handoffId: string;
  requestId?: string;
}
export interface LarkLaneQueryOptions {
  botId: string;
  chatId: string;
  requestId?: string;
}
export interface SetLarkLanePolicyOptions extends LarkLaneQueryOptions {
  policy: LarkLanePolicy;
  directoryPolicy: LarkLaneDirectoryPolicy;
}

export class DaemonClient extends DaemonClientCore {
  personaQuery(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options?: PersonaRequestOptions,
  ) {
    return new PersonaRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.supportsPersonaParity(),
    ).query(module, operation, input, options);
  }
  personaMutate(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options?: PersonaRequestOptions,
  ) {
    return new PersonaRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.supportsPersonaParity(),
    ).mutate(module, operation, input, options);
  }
  private readonly usageRpc: UsageRpcClient;
  private readonly usageScopeRpc: UsageScopeRpcClient;
  private readonly modelApiRpc: ModelApiRpcClient;
  private readonly executionProfileRpc: ExecutionProfileRpcClient;
  private readonly runLivenessRpc: RunLivenessRpcClient;
  private readonly recoveryRpc: ConfirmedRecoveryRpcClient;
  private readonly queuedInputRpc: QueuedInputRpcClient;
  private readonly externalSessionRpc: ExternalSessionRpcClient;
  private readonly wecomOnboardingRpc: WecomOnboardingRpcClient;
  private readonly wecomManagementRpc: WecomManagementRpcClient;

  constructor(config: DaemonClientConfig) {
    super({
      ...config,
      protocolCodec: config.protocolCodec ?? strictProtocolCodec,
    });
    this.recoveryRpc = new ConfirmedRecoveryRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.supportsConfirmedRecovery(),
      () => this.isConnected,
    );
    this.runLivenessRpc = new RunLivenessRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.supportsRunLiveness(),
    );
    this.usageRpc = new UsageRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.usageAnalytics === true,
      () => this.supportsUsageLiveAlerts(),
    );
    this.usageScopeRpc = new UsageScopeRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.usageScopes === true,
    );
    this.modelApiRpc = new ModelApiRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.modelApi === true,
    );
    this.executionProfileRpc = new ExecutionProfileRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.executionProfile === true,
    );
    this.queuedInputRpc = new QueuedInputRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.supportsDaemonQueuedInput(),
    );
    this.externalSessionRpc = new ExternalSessionRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.externalSession === true,
    );
    this.wecomOnboardingRpc = new WecomOnboardingRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.wecomBotApplication === true,
      (handler) => this.subscribeRawMessages(handler),
    );
    this.wecomManagementRpc = new WecomManagementRpcClient(
      (params) => this.sendCorrelatedSessionRequest(params),
      () => this.getLastServerInfoMessage()?.features?.wecomChannelManagement === true,
      (handler) => this.subscribeRawMessages(handler),
    );
  }

  applyWecomBot(
    options?: WecomApplicationOptions,
    onLateApplication?: (
      application: import("@getpaseo/protocol/messages").WecomBotApplication,
    ) => void,
  ) {
    return this.wecomOnboardingRpc.apply(options, onLateApplication);
  }
  getWecomBotApplication(options: WecomApplicationRequestOptions) {
    return this.wecomOnboardingRpc.application("get", options);
  }
  cancelWecomBotApplication(options: WecomApplicationRequestOptions) {
    return this.wecomOnboardingRpc.application("cancel", options);
  }
  retryWecomBotApplication(options: WecomApplicationRequestOptions) {
    return this.wecomOnboardingRpc.application("retry", options);
  }
  getWecomStatus(options?: WecomStatusRequestOptions) {
    return this.wecomOnboardingRpc.status(options);
  }

  manageWecomChannel(
    operation: WecomManagementOperation,
    onLateApplication?: (
      application: import("@getpaseo/protocol/messages").WecomBotApplication,
    ) => void,
  ): Promise<WecomManagementSnapshot> {
    return this.wecomManagementRpc.manage(operation, onLateApplication);
  }

  supportsRunLiveness(): boolean {
    return this.getLastServerInfoMessage()?.features?.runLiveness === true;
  }
  supportsConfirmedRecovery(): boolean {
    return this.getLastServerInfoMessage()?.features?.confirmedRecovery === true;
  }
  supportsDaemonQueuedInput(): boolean {
    return this.getLastServerInfoMessage()?.features?.daemonQueuedInput === true;
  }
  enqueueQueuedInput(
    agentId: string,
    input: { inputId: string; prompt: string | unknown[]; resources: QueuedInputResources },
    options?: QueuedInputRequestOptions,
  ) {
    return this.queuedInputRpc.enqueue(agentId, input, options);
  }
  listQueuedInputs(agentId: string, options?: QueuedInputRequestOptions) {
    return this.queuedInputRpc.list(agentId, options);
  }
  getQueuedInput(agentId: string, inputId: string, options?: QueuedInputRequestOptions) {
    return this.queuedInputRpc.get(agentId, inputId, options);
  }
  reconcileQueuedInput(agentId: string, inputId: string, options?: QueuedInputRequestOptions) {
    return this.queuedInputRpc.reconcile(agentId, inputId, options);
  }
  editQueuedInput(
    agentId: string,
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
    options?: QueuedInputRequestOptions,
  ) {
    return this.queuedInputRpc.edit(agentId, inputId, revision, changes, options);
  }
  reorderQueuedInputs(
    agentId: string,
    entries: Array<{ inputId: string; revision: number }>,
    options?: QueuedInputRequestOptions,
  ) {
    return this.queuedInputRpc.reorder(agentId, entries, options);
  }
  deleteQueuedInput(
    agentId: string,
    inputId: string,
    revision: number,
    options?: QueuedInputRequestOptions,
  ) {
    return this.queuedInputRpc.remove(agentId, inputId, revision, undefined, options);
  }
  steerQueuedInput(
    agentId: string,
    expectedTurnId: string,
    prompt: string | unknown[],
    options?: QueuedInputRequestOptions,
  ) {
    return this.queuedInputRpc.steer(agentId, expectedTurnId, prompt, options);
  }
  listAgentRecoveryActions(agentId: string, options?: RecoveryRequestOptions) {
    return this.recoveryRpc.list(agentId, options);
  }
  getAgentRecoveryAction(agentId: string, actionId: string, options?: RecoveryRequestOptions) {
    return this.recoveryRpc.get(agentId, actionId, options);
  }
  getAgentRecoveryModels(agentId: string, options?: RecoveryRequestOptions) {
    return this.recoveryRpc.models(agentId, options);
  }
  confirmAgentRecoveryAction(agentId: string, actionId: string, options?: RecoveryRequestOptions) {
    return this.recoveryRpc.confirm(agentId, actionId, options);
  }
  waitForAgentRecoveryAction(agentId: string, actionId: string, options?: RecoveryWaitOptions) {
    return this.recoveryRpc.wait(agentId, actionId, options);
  }
  reconcileAgentRecoveryAction(
    agentId: string,
    actionId: string,
    options?: RecoveryRequestOptions,
  ) {
    return this.recoveryRpc.reconcile(agentId, actionId, options);
  }
  getRunLivenessConfig(options?: RunLivenessRequestOptions) {
    return this.runLivenessRpc.getConfig(options);
  }
  configureRunLiveness(config: RunLivenessConfig, options?: RunLivenessRequestOptions) {
    return this.runLivenessRpc.configure(config, options);
  }
  onRunLivenessReminder(handler: (reminder: RunLivenessReminder) => void): () => void {
    return this.on("run_liveness.reminder", (message) => {
      if (this.supportsRunLiveness()) handler(message.payload);
    });
  }

  queryUsage(query: UsageQuery, options?: UsageRequestOptions) {
    return this.usageRpc.queryUsage(query, options);
  }
  queryUsageScopes(query: UsageScopeQuery, options?: UsageRequestOptions) {
    return this.usageScopeRpc.queryUsageScopes(query, options);
  }
  getUsageBudget(options?: UsageRequestOptions) {
    return this.usageRpc.getUsageBudget(options);
  }
  setUsageBudget(budget: MonthlyBudget, options?: UsageRequestOptions) {
    return this.usageRpc.setUsageBudget(budget, options);
  }
  clearUsageBudget(options?: UsageRequestOptions) {
    return this.usageRpc.clearUsageBudget(options);
  }
  listUsageBudgetAlerts(options?: UsageRequestOptions) {
    return this.usageRpc.listUsageBudgetAlerts(options);
  }
  supportsUsageLiveAlerts(): boolean {
    const info = this.getLastServerInfoMessage();
    return (
      this.isConnected &&
      info?.features?.usageAnalytics === true &&
      info?.features?.usageLiveAlerts === true
    );
  }
  listUsageLiveBudgetAlerts(options?: UsageRequestOptions) {
    return this.usageRpc.listUsageLiveBudgetAlerts(options);
  }
  claimUsageLiveBudgetAlert(alertId: string, options?: UsageRequestOptions) {
    return this.usageRpc.claimUsageLiveBudgetAlert(alertId, options);
  }
  claimUsageBudgetAlert(alertId: string, options?: UsageRequestOptions) {
    return this.usageRpc.claimUsageBudgetAlert(alertId, options);
  }
  completeUsageBudgetAlert(
    alertId: string,
    outcome: "presented" | "unknown",
    options?: UsageRequestOptions,
  ) {
    return this.usageRpc.completeUsageBudgetAlert(alertId, outcome, options);
  }

  supportsModelApi(): boolean {
    return this.isConnected && this.getLastServerInfoMessage()?.features?.modelApi === true;
  }
  getModelApiStatus(options?: ModelApiRequestOptions) {
    return this.modelApiRpc.getModelApiStatus(options);
  }
  listModelApiInvocations(options?: ModelApiRequestOptions) {
    return this.modelApiRpc.listModelApiInvocations(options);
  }
  getModelApiConfig(options?: ModelApiRequestOptions) {
    return this.modelApiRpc.getModelApiConfig(options);
  }
  saveModelApiConfig(
    config: import("@getpaseo/protocol/model-api/model-api-messages").ModelApiEditableConfig,
    clientToken?: string,
    options?: ModelApiRequestOptions,
  ) {
    return this.modelApiRpc.saveModelApiConfig(config, clientToken, options);
  }

  supportsExecutionProfile(): boolean {
    return this.isConnected && this.getLastServerInfoMessage()?.features?.executionProfile === true;
  }
  getExecutionProfile(options?: ExecutionProfileRequestOptions) {
    return this.executionProfileRpc.getExecutionProfile(options);
  }
  setExecutionProfile(zeroInjection: boolean, options?: ExecutionProfileRequestOptions) {
    return this.executionProfileRpc.setExecutionProfile(zeroInjection, options);
  }

  supportsExternalSession(): boolean {
    return this.isConnected && this.getLastServerInfoMessage()?.features?.externalSession === true;
  }
  discoverExternalSessions(options?: ExternalSessionRequestOptions) {
    return this.externalSessionRpc.discover(options);
  }
  listExternalSessionBindings(options?: ExternalSessionRequestOptions) {
    return this.externalSessionRpc.list(options);
  }
  attachExternalSession(
    input: ExternalSessionAttachInput,
    options?: ExternalSessionRequestOptions,
  ) {
    return this.externalSessionRpc.attach(input, options);
  }
  sendExternalSessionInput(
    input: ExternalSessionSendInput,
    options?: ExternalSessionRequestOptions,
  ) {
    return this.externalSessionRpc.send(input, options);
  }
  detachExternalSession(bindingId: string, options?: ExternalSessionRequestOptions) {
    return this.externalSessionRpc.detach(bindingId, options);
  }

  async getWecomConfig(options?: GetWecomConfigOptions): Promise<WecomChannelGetConfigPayload> {
    return this.resourceRpc.getWecomConfig(options);
  }

  async setWecomConfig(options: SetWecomConfigOptions): Promise<WecomChannelSetConfigPayload> {
    return this.resourceRpc.setWecomConfig(options);
  }

  listLarkVoiceSummaries(options?: ListLarkVoiceSummariesOptions) {
    return this.resourceRpc.listLarkVoiceSummaries(options);
  }

  listLarkCommands(options?: ListLarkCommandsOptions) {
    return this.resourceRpc.listLarkCommands(options);
  }
  createLarkCommand(config: LarkCommandConfigCreateInput, options?: LarkCommandRequestOptions) {
    return this.resourceRpc.createLarkCommand(config, options);
  }
  updateLarkCommand(
    id: string,
    config: LarkCommandConfigUpdateInput,
    options?: LarkCommandRequestOptions,
  ) {
    return this.resourceRpc.updateLarkCommand(id, config, options);
  }
  deleteLarkCommand(id: string, options?: LarkCommandRequestOptions) {
    return this.resourceRpc.deleteLarkCommand(id, options);
  }
  listLarkCommandExecutions(options?: ListLarkCommandExecutionsOptions) {
    return this.resourceRpc.listLarkCommandExecutions(options);
  }
  pauseLarkCommandExecutions(executionIds: string[], options?: LarkCommandExecutionRequestOptions) {
    return this.resourceRpc.pauseLarkCommandExecutions(executionIds, options);
  }
  deleteLarkCommandExecutions(
    executionIds: string[],
    options?: LarkCommandExecutionRequestOptions,
  ) {
    return this.resourceRpc.deleteLarkCommandExecutions(executionIds, options);
  }

  manageLarkUserIdentity(
    action: import("@getpaseo/protocol/channel/lark/user-identity").LarkUserIdentityAction,
    options?: import("./lark-user-identity-rpc-client.js").LarkUserIdentityRequestOptions,
  ) {
    return this.resourceRpc.manageLarkUserIdentity(action, options);
  }
  manageLarkWorkbench(
    action: import("@getpaseo/protocol/channel/lark/workbench-types").LarkWorkbenchAction,
    options?: import("./lark-workbench-rpc-client.js").LarkWorkbenchRequestOptions,
  ) {
    return this.resourceRpc.manageLarkWorkbench(action, options);
  }
  reviewLarkSubstituteTask(
    modeId: string,
    taskId: string,
    decision: "save" | "send" | "discard",
    body?: string,
  ) {
    return this.resourceRpc.reviewLarkSubstituteTask(modeId, taskId, decision, body);
  }

  getLarkVoiceSummary(actionId: string, options?: LarkVoiceSummaryRequestOptions) {
    return this.resourceRpc.getLarkVoiceSummary(actionId, options);
  }

  cancelLarkVoiceSummary(actionId: string, options?: LarkVoiceSummaryRequestOptions) {
    return this.resourceRpc.cancelLarkVoiceSummary(actionId, options);
  }

  async listLarkAnswerEvaluations(requestId?: string): Promise<LarkAnswerEvaluationListPayload> {
    return this.resourceRpc.listLarkAnswerEvaluations(requestId);
  }

  async getLarkAnswerEvaluation(
    options: GetLarkAnswerEvaluationOptions,
  ): Promise<LarkAnswerEvaluationGetPayload> {
    return this.resourceRpc.getLarkAnswerEvaluation(options);
  }

  async listLarkHandoffs(requestId?: string): Promise<LarkHandoffListPayload> {
    return this.resourceRpc.listLarkHandoffs(requestId);
  }

  async getLarkHandoff(options: GetLarkHandoffOptions): Promise<LarkHandoffGetPayload> {
    return this.resourceRpc.getLarkHandoff(options);
  }

  async getLarkLanePolicy(options: LarkLaneQueryOptions): Promise<LarkLaneGetPolicyPayload> {
    return this.resourceRpc.getLarkLanePolicy(options);
  }

  async setLarkLanePolicy(options: SetLarkLanePolicyOptions): Promise<LarkLaneSetPolicyPayload> {
    return this.resourceRpc.setLarkLanePolicy(options);
  }

  async listLarkLaneBindings(options: LarkLaneQueryOptions): Promise<LarkLaneListBindingsPayload> {
    return this.resourceRpc.listLarkLaneBindings(options);
  }
}
