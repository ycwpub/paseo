import type pino from "pino";
import type { ProviderAvailability } from "../../agent/agent-manager.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { getPidLockInfo } from "../../pid-lock.js";
import { generateLocalPairingOffer } from "../../pairing-offer.js";
import {
  collectDaemonDiagnostics,
  type DaemonWebSocketRuntimeDiagnosticSnapshot,
} from "./diagnostics.js";
import { DaemonSelfUpdateSessionController } from "./daemon-self-update-session-controller.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "../../workspace-registry.js";
import type { HubRelationshipManagement } from "../../hub/relationship-controller.js";
import type { LocalRelayStatus } from "@getpaseo/relay";
import type { RelayDeviceType } from "@getpaseo/protocol/relay-endpoint-config";
import type { DaemonConfigReloadResult } from "../../daemon-config-store.js";
import type { BytedcliLarkAuthService } from "../../bytedcli-lark-auth-service.js";

export interface DaemonRuntimeConfig {
  listen: string | null;
  worktreesRoot?: string;
  appBaseUrl?: string;
  desktopManaged?: boolean;
  relayDeviceType?: RelayDeviceType;
  getLocalRelayStatus?: () => LocalRelayStatus | null;
  deleteLocalRelayHistory?: (historyId: string) => boolean;
  getRelayConfig: () => DaemonRuntimeConfig["relay"];
  relay: {
    enabled: boolean;
    endpoints: Array<{
      endpoint: string;
      useTls: boolean;
      publicEndpoint?: string;
      publicUseTls?: boolean;
      pairingBaseUrl?: string;
    }>;
    pairingBaseUrls: string[];
    local: {
      enabled: boolean;
      listen: string;
      publicEndpoint?: string;
      pairingBaseUrl?: string;
    };
    // Legacy summary fields retained in status payloads.
    endpoint?: string;
    publicEndpoint?: string;
    useTls?: boolean;
    publicUseTls?: boolean;
  } | null;
}

export interface DaemonSessionHost {
  emit(msg: SessionOutboundMessage): void;
  emitLifecycleIntent(intent: {
    type: "restart";
    clientId: string;
    requestId: string;
    reason: string;
  }): void;
}

export interface DaemonSessionOptions {
  host: DaemonSessionHost;
  clientId: string;
  paseoHome: string;
  serverId: string | undefined;
  daemonVersion: string | undefined;
  daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  listAgents: () => ManagedAgent[];
  listProjects: () => Promise<PersistedProjectRecord[]>;
  listWorkspaces: () => Promise<PersistedWorkspaceRecord[]>;
  listProviderAvailability: () => Promise<ProviderAvailability[]>;
  getWebSocketRuntimeMetrics?: () => DaemonWebSocketRuntimeDiagnosticSnapshot | null;
  logger: pino.Logger;
  hubRelationships?: HubRelationshipManagement;
  reloadConfig: () => DaemonConfigReloadResult | Promise<DaemonConfigReloadResult>;
  bytedcliLarkAuthService?: Pick<
    BytedcliLarkAuthService,
    "getStatus" | "startAuthorization" | "verifyAuthorization"
  >;
}

/**
 * A client's read surface for the daemon process itself: its runtime status
 * (pid-lock start time, listen address, relay config, provider availability) and
 * a fresh local pairing offer for connecting a new client. Owns the `daemon.*`
 * RPCs. Reaches no state beyond the never-mutated runtime values injected at
 * construction and the outbound channel.
 */
export class DaemonSession {
  private readonly host: DaemonSessionHost;
  private readonly clientId: string;
  private readonly paseoHome: string;
  private readonly serverId: string | undefined;
  private readonly daemonVersion: string | undefined;
  private readonly daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  private readonly listAgents: () => ManagedAgent[];
  private readonly listProjects: () => Promise<PersistedProjectRecord[]>;
  private readonly listWorkspaces: () => Promise<PersistedWorkspaceRecord[]>;
  private readonly listProviderAvailability: () => Promise<ProviderAvailability[]>;
  private readonly getWebSocketRuntimeMetrics: () => DaemonWebSocketRuntimeDiagnosticSnapshot | null;
  private readonly logger: pino.Logger;
  private readonly selfUpdate: DaemonSelfUpdateSessionController;
  private readonly hubRelationships: HubRelationshipManagement | null;
  private readonly reloadConfig: () => DaemonConfigReloadResult | Promise<DaemonConfigReloadResult>;
  private readonly bytedcliLarkAuthService:
    | Pick<BytedcliLarkAuthService, "getStatus" | "startAuthorization" | "verifyAuthorization">
    | undefined;

  constructor(options: DaemonSessionOptions) {
    this.host = options.host;
    this.clientId = options.clientId;
    this.paseoHome = options.paseoHome;
    this.serverId = options.serverId;
    this.daemonVersion = options.daemonVersion;
    this.daemonRuntimeConfig = options.daemonRuntimeConfig;
    this.listAgents = options.listAgents;
    this.listProjects = options.listProjects;
    this.listWorkspaces = options.listWorkspaces;
    this.listProviderAvailability = options.listProviderAvailability;
    this.getWebSocketRuntimeMetrics = options.getWebSocketRuntimeMetrics ?? (() => null);
    this.logger = options.logger;
    this.hubRelationships = options.hubRelationships ?? null;
    this.reloadConfig = options.reloadConfig;
    this.bytedcliLarkAuthService = options.bytedcliLarkAuthService;
    this.selfUpdate = new DaemonSelfUpdateSessionController({
      clientId: this.clientId,
      daemonVersion: this.daemonVersion ?? null,
      desktopManaged: this.daemonRuntimeConfig?.desktopManaged === true,
      emit: (msg) => this.host.emit(msg),
      emitLifecycleIntent: (intent) => this.host.emitLifecycleIntent(intent),
      sessionLogger: this.logger,
    });
  }

  async handleBytedcliLarkAuthRequest(
    msg: Extract<
      SessionInboundMessage,
      {
        type:
          | "daemon.bytedcli_lark_auth.status.request"
          | "daemon.bytedcli_lark_auth.start.request"
          | "daemon.bytedcli_lark_auth.verify.request";
      }
    >,
  ): Promise<void> {
    const requestId = msg.requestId;
    try {
      if (!this.bytedcliLarkAuthService) {
        throw new Error("当前 Host 不支持 bytedcli 飞书授权检查");
      }
      if (msg.type === "daemon.bytedcli_lark_auth.start.request") {
        const result = await this.bytedcliLarkAuthService.startAuthorization();
        const { authorizationUrl, ...status } = result;
        this.host.emit({
          type: "daemon.bytedcli_lark_auth.start.response",
          payload: { requestId, status, authorizationUrl, error: null },
        });
        return;
      }
      const status =
        msg.type === "daemon.bytedcli_lark_auth.verify.request"
          ? await this.bytedcliLarkAuthService.verifyAuthorization()
          : await this.bytedcliLarkAuthService.getStatus();
      this.host.emit({
        type:
          msg.type === "daemon.bytedcli_lark_auth.verify.request"
            ? "daemon.bytedcli_lark_auth.verify.response"
            : "daemon.bytedcli_lark_auth.status.response",
        payload: { requestId, status, error: null },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error }, "Failed to handle bytedcli Lark authorization request");
      if (msg.type === "daemon.bytedcli_lark_auth.start.request") {
        this.host.emit({
          type: "daemon.bytedcli_lark_auth.start.response",
          payload: { requestId, status: null, authorizationUrl: null, error: message },
        });
        return;
      }
      this.host.emit({
        type:
          msg.type === "daemon.bytedcli_lark_auth.verify.request"
            ? "daemon.bytedcli_lark_auth.verify.response"
            : "daemon.bytedcli_lark_auth.status.response",
        payload: { requestId, status: null, error: message },
      });
    }
  }

  async handleConfigReloadRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.config.reload.request" }>,
  ): Promise<void> {
    try {
      this.host.emit({
        type: "daemon.config.reload.response",
        payload: { requestId: msg.requestId, ...(await this.reloadConfig()) },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to reload daemon config");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: error instanceof Error ? error.message : String(error),
          code: "handler_error",
        },
      });
    }
  }

  async handleHubRelationshipRequest(
    msg: Extract<
      SessionInboundMessage,
      {
        type:
          | "hub.management.daemon.connect.request"
          | "hub.management.daemon.get_status.request"
          | "hub.management.daemon.disconnect.request";
      }
    >,
  ): Promise<void> {
    try {
      if (!this.hubRelationships) throw new Error("Hub relationship management is unavailable");
      if (msg.type === "hub.management.daemon.connect.request") {
        const status = await this.hubRelationships.connect({
          hubUrl: msg.hubUrl,
          token: msg.token,
        });
        this.host.emit({
          type: "hub.management.daemon.connect.response",
          payload: { requestId: msg.requestId, status },
        });
        return;
      }
      if (msg.type === "hub.management.daemon.disconnect.request") {
        const result = await this.hubRelationships.disconnect({ force: msg.force ?? false });
        this.host.emit({
          type: "hub.management.daemon.disconnect.response",
          payload: { requestId: msg.requestId, ...result },
        });
        return;
      }
      this.host.emit({
        type: "hub.management.daemon.get_status.response",
        payload: { requestId: msg.requestId, status: this.hubRelationships.status() },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to handle Hub relationship request");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: error instanceof Error ? error.message : String(error),
          code: "handler_error",
        },
      });
    }
  }

  async handleGetStatusRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.get_status.request" }>,
  ): Promise<void> {
    const pidInfo = await getPidLockInfo(this.paseoHome).catch((error) => {
      this.logger.warn({ err: error }, "Failed to read daemon pid information for status");
      return null;
    });
    const providers = await this.listProviderAvailability()
      .then((availability) =>
        availability.map((provider) => ({
          provider: provider.provider,
          available: provider.available,
          error: provider.error ?? null,
        })),
      )
      .catch((error) => {
        this.logger.warn({ err: error }, "Failed to list provider availability for daemon status");
        return [];
      });
    const relay = this.daemonRuntimeConfig?.relay;
    const localRelayStatus = (() => {
      try {
        return this.daemonRuntimeConfig?.getLocalRelayStatus?.() ?? null;
      } catch (error) {
        this.logger.warn({ err: error }, "Failed to read local Relay runtime status");
        return null;
      }
    })();

    this.host.emit({
      type: "daemon.get_status.response",
      payload: {
        requestId: msg.requestId,
        serverId: this.serverId ?? "",
        version: this.daemonVersion ?? null,
        pid: process.pid,
        ...(process.connected && pidInfo?.pid === process.ppid
          ? { supervisorPid: process.ppid }
          : {}),
        nodePath: process.execPath,
        startedAt: pidInfo?.startedAt ?? null,
        listen: this.daemonRuntimeConfig?.listen ?? null,
        relay: relay
          ? {
              ...relay,
              local: {
                ...relay.local,
                runtime: localRelayStatus,
              },
            }
          : null,
        providers,
      },
    });
  }

  async handleGetPairingOfferRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.get_pairing_offer.request" }>,
  ): Promise<void> {
    try {
      const relay = this.daemonRuntimeConfig?.getRelayConfig();
      const pairing = await generateLocalPairingOffer({
        paseoHome: this.paseoHome,
        relayEnabled: relay?.enabled ?? false,
        relayEndpoints: relay?.endpoints,
        relayPairingBaseUrls: relay?.pairingBaseUrls,
        relayEndpoint: relay?.endpoint,
        relayPublicEndpoint: relay?.publicEndpoint,
        relayUseTls: relay?.useTls,
        relayPublicUseTls: relay?.publicUseTls,
        appBaseUrl: this.daemonRuntimeConfig?.appBaseUrl,
        includeQr: true,
        logger: this.logger,
      });
      this.host.emit({
        type: "daemon.get_pairing_offer.response",
        payload: {
          requestId: msg.requestId,
          url: pairing.url ?? "",
          qr: pairing.qr ?? null,
          relayEnabled: pairing.relayEnabled,
          offers: pairing.offers,
        },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to handle daemon pairing offer request");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: "daemon.get_pairing_offer.request",
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  handleDeleteRelayHistoryRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.relay_history.delete.request" }>,
  ): void {
    const historyId = msg.historyId.trim();
    const success = this.daemonRuntimeConfig?.deleteLocalRelayHistory?.(historyId) ?? false;
    this.host.emit({
      type: "daemon.relay_history.delete.response",
      payload: {
        requestId: msg.requestId,
        historyId,
        success,
        error: success ? null : "Relay 历史记录不存在",
      },
    });
  }

  async handleDiagnosticsRequest(
    msg: Extract<SessionInboundMessage, { type: "diagnostics.request" }>,
  ): Promise<void> {
    try {
      const diagnostic = await collectDaemonDiagnostics({
        paseoHome: this.paseoHome,
        serverId: this.serverId,
        daemonVersion: this.daemonVersion,
        daemonRuntimeConfig: this.daemonRuntimeConfig,
        listAgents: this.listAgents,
        listProjects: this.listProjects,
        listWorkspaces: this.listWorkspaces,
        listProviderAvailability: this.listProviderAvailability,
        getWebSocketRuntimeMetrics: this.getWebSocketRuntimeMetrics,
        logger: this.logger,
      });
      this.host.emit({
        type: "diagnostics.response",
        payload: {
          requestId: msg.requestId,
          diagnostic,
        },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to handle diagnostics request");
      this.host.emit({
        type: "diagnostics.response",
        payload: {
          requestId: msg.requestId,
          diagnostic: `Paseo diagnostics\n  Error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      });
    }
  }

  async handleUpdateRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.update.request" }>,
  ): Promise<void> {
    await this.selfUpdate.dispatch(msg);
  }
}
