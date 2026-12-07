import type {
  PluginState,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type pino from "pino";
import type { McpStore } from "../mcp/mcp-store.js";
import type { SkillStore } from "../skill/skill-store.js";
import type { PluginService } from "./plugin-service.js";

export type PluginSessionRequest = Extract<
  SessionInboundMessage,
  {
    type:
      | "plugin.list.request"
      | "plugin.marketplace.add.request"
      | "plugin.marketplace.remove.request"
      | "plugin.install.request"
      | "plugin.set_enabled.request"
      | "plugin.uninstall.request"
      | "plugin.app.get.request"
      | "plugin.app.html-preview.get.request"
      | "plugin.app.configure.request"
      | "plugin.app.project.list.request"
      | "plugin.app.project.copy.request"
      | "plugin.app.project.delete.request"
      | "plugin.app.generate.request"
      | "plugin.app.action.submit.request"
      | "plugin.app.job.get.request"
      | "plugin.app.job.list.request"
      | "plugin.app.job.draft.create.request"
      | "plugin.app.job.update.request"
      | "plugin.app.job.start.request"
      | "plugin.app.job.delete.request"
      | "plugin.alert_troubleshooter.enqueue_record.request"
      | "plugin.alert_troubleshooter.scan_now.request"
      | "plugin.alert_troubleshooter.task.list.request"
      | "plugin.alert_troubleshooter.task.inspect.request"
      | "plugin.alert_troubleshooter.task.pause.request"
      | "plugin.alert_troubleshooter.task.delete.request"
      | "plugin.http.submit.request"
      | "plugin.http.config.get.request"
      | "plugin.http.config.save.request"
      | "plugin.http.local_addresses.get.request"
      | "plugin.http.test.request"
      | "plugin.http.job.delete_many.request"
      | "plugin.http.job.cleanup.request";
  }
>;

const PLUGIN_SESSION_REQUEST_TYPES = new Set<SessionInboundMessage["type"]>([
  "plugin.list.request",
  "plugin.marketplace.add.request",
  "plugin.marketplace.remove.request",
  "plugin.install.request",
  "plugin.set_enabled.request",
  "plugin.uninstall.request",
  "plugin.app.get.request",
  "plugin.app.html-preview.get.request",
  "plugin.app.configure.request",
  "plugin.app.project.list.request",
  "plugin.app.project.copy.request",
  "plugin.app.project.delete.request",
  "plugin.app.generate.request",
  "plugin.app.action.submit.request",
  "plugin.http.submit.request",
  "plugin.app.job.get.request",
  "plugin.app.job.list.request",
  "plugin.app.job.draft.create.request",
  "plugin.app.job.update.request",
  "plugin.app.job.start.request",
  "plugin.app.job.delete.request",
  "plugin.alert_troubleshooter.enqueue_record.request",
  "plugin.alert_troubleshooter.scan_now.request",
  "plugin.alert_troubleshooter.task.list.request",
  "plugin.alert_troubleshooter.task.inspect.request",
  "plugin.alert_troubleshooter.task.pause.request",
  "plugin.alert_troubleshooter.task.delete.request",
  "plugin.http.config.get.request",
  "plugin.http.config.save.request",
  "plugin.http.local_addresses.get.request",
  "plugin.http.test.request",
  "plugin.http.job.delete_many.request",
  "plugin.http.job.cleanup.request",
]);

export function isPluginSessionRequest(
  message: SessionInboundMessage,
): message is PluginSessionRequest {
  return PLUGIN_SESSION_REQUEST_TYPES.has(message.type);
}

type PluginJobMutationRequest = Extract<
  PluginSessionRequest,
  {
    type:
      | "plugin.app.job.draft.create.request"
      | "plugin.app.job.update.request"
      | "plugin.app.job.start.request"
      | "plugin.app.job.delete.request";
  }
>;

type PluginCatalogRequest = Extract<
  PluginSessionRequest,
  {
    type:
      | "plugin.list.request"
      | "plugin.marketplace.add.request"
      | "plugin.marketplace.remove.request"
      | "plugin.install.request"
      | "plugin.set_enabled.request"
      | "plugin.uninstall.request";
  }
>;

type PluginAppRequest = Extract<
  PluginSessionRequest,
  {
    type:
      | "plugin.app.get.request"
      | "plugin.app.html-preview.get.request"
      | "plugin.app.configure.request"
      | "plugin.app.project.list.request"
      | "plugin.app.project.copy.request"
      | "plugin.app.project.delete.request"
      | "plugin.app.generate.request"
      | "plugin.app.action.submit.request"
      | "plugin.alert_troubleshooter.enqueue_record.request"
      | "plugin.alert_troubleshooter.scan_now.request"
      | "plugin.alert_troubleshooter.task.list.request"
      | "plugin.alert_troubleshooter.task.inspect.request"
      | "plugin.alert_troubleshooter.task.pause.request"
      | "plugin.alert_troubleshooter.task.delete.request"
      | "plugin.http.submit.request"
      | "plugin.app.job.get.request"
      | "plugin.app.job.list.request";
  }
>;

type PluginHttpManagementRequest = Extract<
  PluginSessionRequest,
  {
    type:
      | "plugin.http.config.get.request"
      | "plugin.http.config.save.request"
      | "plugin.http.local_addresses.get.request"
      | "plugin.http.test.request"
      | "plugin.http.job.delete_many.request"
      | "plugin.http.job.cleanup.request";
  }
>;

function isPluginJobMutationRequest(
  message: PluginSessionRequest,
): message is PluginJobMutationRequest {
  return (
    message.type === "plugin.app.job.draft.create.request" ||
    message.type === "plugin.app.job.update.request" ||
    message.type === "plugin.app.job.start.request" ||
    message.type === "plugin.app.job.delete.request"
  );
}

function isPluginCatalogRequest(message: PluginSessionRequest): message is PluginCatalogRequest {
  return (
    message.type === "plugin.list.request" ||
    message.type === "plugin.marketplace.add.request" ||
    message.type === "plugin.marketplace.remove.request" ||
    message.type === "plugin.install.request" ||
    message.type === "plugin.set_enabled.request" ||
    message.type === "plugin.uninstall.request"
  );
}

function isPluginAppRequest(message: PluginSessionRequest): message is PluginAppRequest {
  return (
    message.type === "plugin.app.get.request" ||
    message.type === "plugin.app.html-preview.get.request" ||
    message.type === "plugin.app.configure.request" ||
    message.type === "plugin.app.project.list.request" ||
    message.type === "plugin.app.project.copy.request" ||
    message.type === "plugin.app.project.delete.request" ||
    message.type === "plugin.app.generate.request" ||
    message.type === "plugin.app.action.submit.request" ||
    message.type === "plugin.alert_troubleshooter.enqueue_record.request" ||
    message.type === "plugin.alert_troubleshooter.scan_now.request" ||
    message.type === "plugin.alert_troubleshooter.task.list.request" ||
    message.type === "plugin.alert_troubleshooter.task.inspect.request" ||
    message.type === "plugin.alert_troubleshooter.task.pause.request" ||
    message.type === "plugin.alert_troubleshooter.task.delete.request" ||
    message.type === "plugin.http.submit.request" ||
    message.type === "plugin.app.job.get.request" ||
    message.type === "plugin.app.job.list.request"
  );
}

function requirePluginProjectId(projectId: string | undefined): string {
  if (!projectId) {
    throw new Error("This plugin app requires a Project. Update Paseo and reopen the plugin.");
  }
  return projectId;
}

export interface PluginSessionHost {
  emit(message: SessionOutboundMessage): void;
}

export class PluginSession {
  private readonly host: PluginSessionHost;
  private readonly service: PluginService;
  private readonly mcpStore: McpStore;
  private readonly skillStore: SkillStore;
  private readonly logger: pino.Logger;

  constructor(options: {
    host: PluginSessionHost;
    service: PluginService;
    mcpStore: McpStore;
    skillStore: SkillStore;
    logger: pino.Logger;
  }) {
    this.host = options.host;
    this.service = options.service;
    this.mcpStore = options.mcpStore;
    this.skillStore = options.skillStore;
    this.logger = options.logger.child({ module: "plugin-session" });
  }

  async handleRequest(message: PluginSessionRequest): Promise<void> {
    try {
      if (isPluginJobMutationRequest(message)) {
        await this.handleJobMutation(message);
        return;
      }
      if (isPluginCatalogRequest(message)) {
        await this.handleCatalogRequest(message);
        return;
      }
      if (isPluginAppRequest(message)) {
        await this.handleAppRequest(message);
        return;
      }
      await this.handleHttpManagementRequest(message);
    } catch (error) {
      if (message.type === "plugin.alert_troubleshooter.task.inspect.request") {
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.inspect.response",
          payload: {
            requestId: message.requestId,
            inspection: null,
            error: "任务授权诊断暂不可用",
          },
        });
        return;
      }
      const messageText = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error, requestType: message.type }, "Plugin RPC failed");
      await this.emitError(message, messageText);
    }
  }

  private async handleCatalogRequest(message: PluginCatalogRequest): Promise<void> {
    switch (message.type) {
      case "plugin.list.request": {
        const state = message.refresh
          ? await this.service.refresh()
          : await this.service.getState();
        this.host.emit({
          type: "plugin.list.response",
          payload: { requestId: message.requestId, ...state, error: null },
        });
        return;
      }
      case "plugin.marketplace.add.request": {
        const result = await this.service.addMarketplace(message.path);
        await this.emitChanged(result.state);
        this.host.emit({
          type: "plugin.marketplace.add.response",
          payload: {
            requestId: message.requestId,
            marketplace: result.marketplace,
            ...result.state,
            error: null,
          },
        });
        return;
      }
      case "plugin.marketplace.remove.request": {
        const result = await this.service.removeMarketplace(message.marketplaceId);
        await this.emitChanged(result.state);
        this.host.emit({
          type: "plugin.marketplace.remove.response",
          payload: {
            requestId: message.requestId,
            marketplaceId: message.marketplaceId,
            ok: result.ok,
            ...result.state,
            error: result.ok ? null : "Marketplace not found or cannot be removed",
          },
        });
        return;
      }
      case "plugin.install.request": {
        const result = await this.service.install(message.source);
        await this.emitResourceChanges();
        await this.emitChanged(result.state);
        this.host.emit({
          type: "plugin.install.response",
          payload: {
            requestId: message.requestId,
            plugin: result.plugin,
            state: result.state,
            error: null,
          },
        });
        return;
      }
      case "plugin.set_enabled.request": {
        const result = await this.service.setEnabled(message.pluginId, message.enabled);
        await this.emitResourceChanges();
        await this.emitChanged(result.state);
        this.host.emit({
          type: "plugin.set_enabled.response",
          payload: {
            requestId: message.requestId,
            plugin: result.plugin,
            state: result.state,
            error: null,
          },
        });
        return;
      }
      case "plugin.uninstall.request": {
        const result = await this.service.uninstall(message.pluginId);
        await this.emitResourceChanges();
        await this.emitChanged(result.state);
        this.host.emit({
          type: "plugin.uninstall.response",
          payload: {
            requestId: message.requestId,
            pluginId: message.pluginId,
            ok: result.ok,
            ...result.state,
            error: result.ok ? null : "Plugin not found",
          },
        });
        return;
      }
    }
  }

  // oxlint-disable-next-line complexity -- one exhaustive protocol dispatcher keeps request/response pairing visible.
  private async handleAppRequest(message: PluginAppRequest): Promise<void> {
    switch (message.type) {
      case "plugin.app.get.request": {
        const projectId = requirePluginProjectId(message.projectId);
        this.host.emit({
          type: "plugin.app.get.response",
          payload: {
            requestId: message.requestId,
            app: await this.service.getApp(message.pluginId, message.appId, projectId),
            error: null,
          },
        });
        return;
      }
      case "plugin.app.html-preview.get.request": {
        const preview = await this.service.getAppHtmlPreview(
          message.pluginId,
          message.appId,
          message.projectId,
        );
        this.host.emit({
          type: "plugin.app.html-preview.get.response",
          payload: {
            requestId: message.requestId,
            html: preview?.html ?? null,
            htmlPath: preview?.htmlPath ?? null,
            error: null,
          },
        });
        return;
      }
      case "plugin.app.configure.request": {
        this.host.emit({
          type: "plugin.app.configure.response",
          payload: {
            requestId: message.requestId,
            app: await this.service.configureApp(
              message.pluginId,
              message.appId,
              message.projectId,
              message.defaultAgent,
              message.data,
              message.credentials,
            ),
            error: null,
          },
        });
        return;
      }
      case "plugin.alert_troubleshooter.enqueue_record.request": {
        const uniqueId = message.uniqueId ?? `result_id:${message.resultId ?? ""}`;
        const queued = await this.service.enqueueAlertTroubleshooterRecord({
          pluginId: message.pluginId,
          appId: message.appId,
          projectId: message.projectId,
          ...(message.uniqueId ? { uniqueId: message.uniqueId } : {}),
          ...(message.resultId ? { resultId: message.resultId } : {}),
        });
        this.host.emit({
          type: "plugin.alert_troubleshooter.enqueue_record.response",
          payload: {
            requestId: message.requestId,
            queued,
            uniqueId,
            resultId: message.resultId ?? null,
            error: null,
          },
        });
        return;
      }
      case "plugin.alert_troubleshooter.scan_now.request": {
        const summary = await this.service.scanAlertTroubleshooterNow(message);
        this.host.emit({
          type: "plugin.alert_troubleshooter.scan_now.response",
          payload: {
            requestId: message.requestId,
            ...summary,
            tasks: await this.service.listAlertTroubleshooterTasks(message),
            error: null,
          },
        });
        return;
      }
      case "plugin.alert_troubleshooter.task.list.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.list.response",
          payload: {
            requestId: message.requestId,
            tasks: await this.service.listAlertTroubleshooterTasks(message),
            error: null,
          },
        });
        return;
      case "plugin.alert_troubleshooter.task.inspect.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.inspect.response",
          payload: {
            requestId: message.requestId,
            inspection: await this.service.inspectAlertTroubleshooterTask(message),
            error: null,
          },
        });
        return;
      case "plugin.alert_troubleshooter.task.pause.request": {
        const pausedTaskIds = await this.service.pauseAlertTroubleshooterTasks(message);
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.pause.response",
          payload: {
            requestId: message.requestId,
            pausedTaskIds,
            tasks: await this.service.listAlertTroubleshooterTasks(message),
            error: null,
          },
        });
        return;
      }
      case "plugin.alert_troubleshooter.task.delete.request": {
        const deletedTaskIds = await this.service.deleteAlertTroubleshooterTasks(message);
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.delete.response",
          payload: {
            requestId: message.requestId,
            deletedTaskIds,
            tasks: await this.service.listAlertTroubleshooterTasks(message),
            error: null,
          },
        });
        return;
      }
      case "plugin.app.project.list.request": {
        this.host.emit({
          type: "plugin.app.project.list.response",
          payload: {
            requestId: message.requestId,
            projects: await this.service.listAppProjects(message.pluginId, message.appId),
            error: null,
          },
        });
        return;
      }
      case "plugin.app.project.copy.request": {
        this.host.emit({
          type: "plugin.app.project.copy.response",
          payload: {
            requestId: message.requestId,
            app: await this.service.copyAppProject(
              message.pluginId,
              message.appId,
              message.sourceProjectId,
              message.targetProjectId,
            ),
            error: null,
          },
        });
        return;
      }
      case "plugin.app.project.delete.request": {
        const deleted = await this.service.deleteAppProject(
          message.pluginId,
          message.appId,
          message.projectId,
        );
        this.host.emit({
          type: "plugin.app.project.delete.response",
          payload: {
            requestId: message.requestId,
            projectId: message.projectId,
            deleted,
            error: deleted ? null : "Plugin project not found",
          },
        });
        return;
      }
      case "plugin.app.generate.request": {
        const projectId = requirePluginProjectId(message.projectId);
        this.host.emit({
          type: "plugin.app.generate.response",
          payload: {
            requestId: message.requestId,
            app: await this.service.generateApp(
              message.pluginId,
              message.appId,
              projectId,
              message.prompt,
            ),
            error: null,
          },
        });
        return;
      }
      case "plugin.app.action.submit.request": {
        const projectId = requirePluginProjectId(message.projectId);
        this.host.emit({
          type: "plugin.app.action.submit.response",
          payload: {
            requestId: message.requestId,
            job: await this.service.submitAppAction({
              pluginId: message.pluginId,
              appId: message.appId,
              projectId,
              componentId: message.componentId,
              form: message.form,
            }),
            error: null,
          },
        });
        return;
      }
      case "plugin.http.submit.request": {
        this.host.emit({
          type: "plugin.http.submit.response",
          payload: {
            requestId: message.requestId,
            job: await this.service.submitHttpService(
              message.pluginId,
              message.serviceName,
              message.input,
            ),
            error: null,
          },
        });
        return;
      }
      case "plugin.app.job.get.request": {
        const job = await this.service.getAppJob(message.processId);
        this.host.emit({
          type: "plugin.app.job.get.response",
          payload: {
            requestId: message.requestId,
            job,
            error: job ? null : "Plugin app processing job not found",
          },
        });
        return;
      }
      case "plugin.app.job.list.request": {
        this.host.emit({
          type: "plugin.app.job.list.response",
          payload: {
            requestId: message.requestId,
            jobs: await this.service.listAppJobs({
              pluginId: message.pluginId,
              serviceName: message.serviceName,
              projectId: message.projectId,
              limit: message.limit,
              statuses: message.filters?.statuses,
              listenerId: message.filters?.listenerId,
              routeId: message.filters?.routeId,
              createdBefore: message.filters?.createdBefore,
              createdAfter: message.filters?.createdAfter,
            }),
            error: null,
          },
        });
        return;
      }
    }
  }

  private async handleHttpManagementRequest(message: PluginHttpManagementRequest): Promise<void> {
    switch (message.type) {
      case "plugin.http.config.get.request": {
        const result = await this.service.getHttpProjectConfig(message.pluginId, message.projectId);
        this.host.emit({
          type: "plugin.http.config.get.response",
          payload: { requestId: message.requestId, ...result, error: null },
        });
        return;
      }
      case "plugin.http.config.save.request": {
        const result = await this.service.saveHttpProjectConfig(message.config);
        this.host.emit({
          type: "plugin.http.config.save.response",
          payload: { requestId: message.requestId, ...result, error: null },
        });
        return;
      }
      case "plugin.http.local_addresses.get.request": {
        this.host.emit({
          type: "plugin.http.local_addresses.get.response",
          payload: {
            requestId: message.requestId,
            addresses: this.service.getHttpLocalAddresses(),
            error: null,
          },
        });
        return;
      }
      case "plugin.http.test.request": {
        const result = await this.service.testHttpProjectRoute({
          pluginId: message.pluginId,
          projectId: message.projectId,
          listenerId: message.listenerId,
          target: message.target,
          body: message.body,
        });
        this.host.emit({
          type: "plugin.http.test.response",
          payload: { requestId: message.requestId, ...result },
        });
        return;
      }
      case "plugin.http.job.delete_many.request": {
        const result = await this.service.deleteAppJobs(message.processIds);
        this.host.emit({
          type: "plugin.http.job.delete_many.response",
          payload: { requestId: message.requestId, ...result, error: null },
        });
        return;
      }
      case "plugin.http.job.cleanup.request": {
        const deleted = await this.service.cleanupHttpProjectJobs(
          message.pluginId,
          message.projectId,
        );
        this.host.emit({
          type: "plugin.http.job.cleanup.response",
          payload: { requestId: message.requestId, deleted, error: null },
        });
        return;
      }
    }
  }

  private async handleJobMutation(message: PluginJobMutationRequest): Promise<void> {
    if (message.type === "plugin.app.job.draft.create.request") {
      const job = await this.service.createAppJobDraft(
        message.pluginId,
        message.serviceName,
        message.projectId,
        message.input,
      );
      this.host.emit({
        type: "plugin.app.job.draft.create.response",
        payload: { requestId: message.requestId, job, error: null },
      });
      return;
    }
    if (message.type === "plugin.app.job.update.request") {
      const job = await this.service.updateAppJob(message.processId, message.input);
      this.host.emit({
        type: "plugin.app.job.update.response",
        payload: {
          requestId: message.requestId,
          job,
          error: job ? null : "Plugin app processing job not found",
        },
      });
      return;
    }
    if (message.type === "plugin.app.job.start.request") {
      const job = await this.service.startAppJob(message.processId);
      this.host.emit({
        type: "plugin.app.job.start.response",
        payload: {
          requestId: message.requestId,
          job,
          error: job ? null : "Plugin app processing job not found",
        },
      });
      return;
    }
    const deleted = await this.service.deleteAppJob(message.processId);
    this.host.emit({
      type: "plugin.app.job.delete.response",
      payload: {
        requestId: message.requestId,
        processId: message.processId,
        deleted,
        error: deleted ? null : "Plugin app processing job not found",
      },
    });
  }

  private async emitChanged(state?: PluginState): Promise<void> {
    this.host.emit({ type: "plugin.changed", payload: state ?? (await this.service.getState()) });
  }

  private async emitResourceChanges(): Promise<void> {
    this.host.emit({
      type: "skill.changed",
      payload: { skills: await this.skillStore.list() },
    });
    this.host.emit({
      type: "mcp.changed",
      payload: { servers: await this.mcpStore.list() },
    });
  }

  private emitJobMutationError(message: PluginJobMutationRequest, error: string): void {
    switch (message.type) {
      case "plugin.app.job.draft.create.request":
        this.host.emit({
          type: "plugin.app.job.draft.create.response",
          payload: { requestId: message.requestId, job: null, error },
        });
        return;
      case "plugin.app.job.update.request":
        this.host.emit({
          type: "plugin.app.job.update.response",
          payload: { requestId: message.requestId, job: null, error },
        });
        return;
      case "plugin.app.job.start.request":
        this.host.emit({
          type: "plugin.app.job.start.response",
          payload: { requestId: message.requestId, job: null, error },
        });
        return;
      case "plugin.app.job.delete.request":
        this.host.emit({
          type: "plugin.app.job.delete.response",
          payload: {
            requestId: message.requestId,
            processId: message.processId,
            deleted: false,
            error,
          },
        });
        return;
    }
  }

  private emitPluginAppError(message: PluginAppRequest, error: string): void {
    if (message.type === "plugin.alert_troubleshooter.task.inspect.request") {
      this.host.emit({
        type: "plugin.alert_troubleshooter.task.inspect.response",
        payload: { requestId: message.requestId, inspection: null, error: "任务授权诊断暂不可用" },
      });
      return;
    }
    this.emitOtherPluginAppError(message, error);
  }

  private emitOtherPluginAppError(
    message: Exclude<
      PluginAppRequest,
      { type: "plugin.alert_troubleshooter.task.inspect.request" }
    >,
    error: string,
  ): void {
    switch (message.type) {
      case "plugin.app.get.request":
        this.host.emit({
          type: "plugin.app.get.response",
          payload: { requestId: message.requestId, app: null, error },
        });
        return;
      case "plugin.app.html-preview.get.request":
        this.host.emit({
          type: "plugin.app.html-preview.get.response",
          payload: {
            requestId: message.requestId,
            html: null,
            htmlPath: null,
            error,
          },
        });
        return;
      case "plugin.app.configure.request":
        this.host.emit({
          type: "plugin.app.configure.response",
          payload: { requestId: message.requestId, app: null, error },
        });
        return;
      case "plugin.app.project.list.request":
        this.host.emit({
          type: "plugin.app.project.list.response",
          payload: { requestId: message.requestId, projects: [], error },
        });
        return;
      case "plugin.app.project.copy.request":
        this.host.emit({
          type: "plugin.app.project.copy.response",
          payload: { requestId: message.requestId, app: null, error },
        });
        return;
      case "plugin.app.project.delete.request":
        this.host.emit({
          type: "plugin.app.project.delete.response",
          payload: {
            requestId: message.requestId,
            projectId: message.projectId,
            deleted: false,
            error,
          },
        });
        return;
      case "plugin.app.generate.request":
        this.host.emit({
          type: "plugin.app.generate.response",
          payload: { requestId: message.requestId, app: null, error },
        });
        return;
      case "plugin.app.action.submit.request":
        this.host.emit({
          type: "plugin.app.action.submit.response",
          payload: { requestId: message.requestId, job: null, error },
        });
        return;
      case "plugin.alert_troubleshooter.enqueue_record.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.enqueue_record.response",
          payload: {
            requestId: message.requestId,
            queued: false,
            uniqueId: message.uniqueId ?? `result_id:${message.resultId ?? ""}`,
            resultId: message.resultId ?? null,
            error,
          },
        });
        return;
      case "plugin.alert_troubleshooter.scan_now.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.scan_now.response",
          payload: {
            requestId: message.requestId,
            tasks: [],
            matchedCount: 0,
            failureCount: 0,
            auditFile: null,
            error,
          },
        });
        return;
      case "plugin.alert_troubleshooter.task.list.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.list.response",
          payload: { requestId: message.requestId, tasks: [], error },
        });
        return;
      case "plugin.alert_troubleshooter.task.pause.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.pause.response",
          payload: { requestId: message.requestId, pausedTaskIds: [], tasks: [], error },
        });
        return;
      case "plugin.alert_troubleshooter.task.delete.request":
        this.host.emit({
          type: "plugin.alert_troubleshooter.task.delete.response",
          payload: { requestId: message.requestId, deletedTaskIds: [], tasks: [], error },
        });
        return;
      case "plugin.http.submit.request":
        this.host.emit({
          type: "plugin.http.submit.response",
          payload: { requestId: message.requestId, job: null, error },
        });
        return;
      case "plugin.app.job.get.request":
        this.host.emit({
          type: "plugin.app.job.get.response",
          payload: { requestId: message.requestId, job: null, error },
        });
        return;
      case "plugin.app.job.list.request":
        this.host.emit({
          type: "plugin.app.job.list.response",
          payload: { requestId: message.requestId, jobs: [], error },
        });
        return;
    }
  }

  private async emitError(message: PluginSessionRequest, error: string): Promise<void> {
    if (isPluginJobMutationRequest(message)) {
      this.emitJobMutationError(message, error);
      return;
    }
    if (isPluginAppRequest(message)) {
      this.emitPluginAppError(message, error);
      return;
    }
    const state = await this.service.getState();
    switch (message.type) {
      case "plugin.list.request":
        this.host.emit({
          type: "plugin.list.response",
          payload: { requestId: message.requestId, ...state, error },
        });
        return;
      case "plugin.marketplace.add.request":
        this.host.emit({
          type: "plugin.marketplace.add.response",
          payload: { requestId: message.requestId, marketplace: null, ...state, error },
        });
        return;
      case "plugin.marketplace.remove.request":
        this.host.emit({
          type: "plugin.marketplace.remove.response",
          payload: {
            requestId: message.requestId,
            marketplaceId: message.marketplaceId,
            ok: false,
            ...state,
            error,
          },
        });
        return;
      case "plugin.install.request":
        this.host.emit({
          type: "plugin.install.response",
          payload: { requestId: message.requestId, plugin: null, state, error },
        });
        return;
      case "plugin.set_enabled.request":
        this.host.emit({
          type: "plugin.set_enabled.response",
          payload: { requestId: message.requestId, plugin: null, state, error },
        });
        return;
      case "plugin.uninstall.request":
        this.host.emit({
          type: "plugin.uninstall.response",
          payload: {
            requestId: message.requestId,
            pluginId: message.pluginId,
            ok: false,
            ...state,
            error,
          },
        });
        return;
      case "plugin.http.config.get.request":
        this.host.emit({
          type: "plugin.http.config.get.response",
          payload: { requestId: message.requestId, config: null, runtimes: [], error },
        });
        return;
      case "plugin.http.config.save.request":
        this.host.emit({
          type: "plugin.http.config.save.response",
          payload: { requestId: message.requestId, config: null, runtimes: [], error },
        });
        return;
      case "plugin.http.local_addresses.get.request":
        this.host.emit({
          type: "plugin.http.local_addresses.get.response",
          payload: { requestId: message.requestId, addresses: [], error },
        });
        return;
      case "plugin.http.test.request":
        this.host.emit({
          type: "plugin.http.test.response",
          payload: {
            requestId: message.requestId,
            requestUrl: null,
            statusCode: null,
            durationMs: 0,
            headers: {},
            bodyText: "",
            error,
          },
        });
        return;
      case "plugin.http.job.delete_many.request":
        this.host.emit({
          type: "plugin.http.job.delete_many.response",
          payload: { requestId: message.requestId, deleted: [], skipped: [], error },
        });
        return;
      case "plugin.http.job.cleanup.request":
        this.host.emit({
          type: "plugin.http.job.cleanup.response",
          payload: { requestId: message.requestId, deleted: [], error },
        });
        return;
    }
  }
}
