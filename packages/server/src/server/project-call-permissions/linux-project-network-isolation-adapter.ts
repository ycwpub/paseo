import { z } from "zod";
import type { ProjectNetworkIsolationAdapter } from "./project-network-enforcer.js";
import type { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import type { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import { PROJECT_NETWORK_ENV } from "../../utils/project-network-process.js";
import { inspectLinuxHelper } from "./helper-install/paths.js";
import { httpsInspectionCaEnvironment, type HttpsInspectionTrustPaths } from "./project-mitm-ca.js";

const LinuxProjectNetworkHelperStatusSchema = z
  .object({
    version: z.string().min(1),
    capability: z.string().min(1),
    privilege_active: z.boolean(),
    strict_ready: z.boolean(),
  })
  .strict();

export interface LinuxProjectNetworkHelperStatus {
  version: string;
  capability: string;
  privilegeActive: boolean;
  strictReady: boolean;
}

export function parseLinuxProjectNetworkHelperStatus(
  output: string,
): LinuxProjectNetworkHelperStatus {
  try {
    const parsed = LinuxProjectNetworkHelperStatusSchema.parse(JSON.parse(output));
    return {
      version: parsed.version,
      capability: parsed.capability,
      privilegeActive: parsed.privilege_active,
      strictReady: parsed.strict_ready,
    };
  } catch (error) {
    throw new Error("Invalid Linux network helper status", { cause: error });
  }
}

export interface LinuxProjectNetworkIsolationAdapterOptions {
  platform?: NodeJS.Platform;
  externalProxyAvailable?: boolean;
  helperPath?: string | null;
  resolveHelper?: typeof inspectLinuxHelper;
  proxyServer?: Pick<ProjectEgressProxyServer, "start">;
  credentials?: Pick<ProjectEgressProxyCredentials, "issue">;
  httpsInspectionTrust?: HttpsInspectionTrustPaths;
}

export class LinuxProjectNetworkIsolationAdapter implements ProjectNetworkIsolationAdapter {
  private readonly platform: NodeJS.Platform;
  private readonly externalProxyAvailable: boolean;
  private readonly helperPath: string | null;
  private readonly resolveHelper: typeof inspectLinuxHelper;
  private readonly proxyServer: Pick<ProjectEgressProxyServer, "start"> | null;
  private readonly credentials: Pick<ProjectEgressProxyCredentials, "issue"> | null;
  private readonly httpsInspectionTrust?: HttpsInspectionTrustPaths;

  public constructor(options: LinuxProjectNetworkIsolationAdapterOptions) {
    this.platform = options.platform ?? process.platform;
    this.externalProxyAvailable = options.externalProxyAvailable ?? false;
    this.helperPath = options.helperPath?.trim() || null;
    this.resolveHelper = options.resolveHelper ?? inspectLinuxHelper;
    this.proxyServer = options.proxyServer ?? null;
    this.credentials = options.credentials ?? null;
    this.httpsInspectionTrust = options.httpsInspectionTrust;
  }

  public async status(_projectId: string): Promise<"active" | "unavailable"> {
    if (this.platform !== "linux" || !this.externalProxyAvailable) {
      return "unavailable";
    }
    try {
      const helper = await this.resolveHelper({
        platform: this.platform,
        helperPath: this.helperPath,
      });
      return helper.ready && helper.path ? "active" : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  public async prepare(input: {
    projectId: string;
    workspaceId?: string;
    source: string;
  }): Promise<Record<string, string>> {
    if (
      this.platform !== "linux" ||
      !this.externalProxyAvailable ||
      !this.proxyServer ||
      !this.credentials
    ) {
      throw new Error("Linux Project network isolation is not fully configured");
    }
    const helper = await this.resolveHelper({
      platform: this.platform,
      helperPath: this.helperPath,
    });
    if (!helper.ready || !helper.path) throw new Error(helper.reason || "Linux 网络 helper 未就绪");
    const proxy = await this.proxyServer.start();
    const credential = this.credentials.issue({
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : { projectId: input.projectId }),
      source: input.source,
      ...(this.httpsInspectionTrust ? { trustsHttpsInspectionCa: true } : {}),
    });
    return {
      [PROJECT_NETWORK_ENV.enabled]: "1",
      [PROJECT_NETWORK_ENV.helperPath]: helper.path,
      [PROJECT_NETWORK_ENV.proxyPort]: String(proxy.port),
      [PROJECT_NETWORK_ENV.proxyToken]: credential.token,
      ...(this.httpsInspectionTrust ? { NODE_USE_ENV_PROXY: "1" } : {}),
      ...httpsInspectionCaEnvironment(this.httpsInspectionTrust),
    };
  }
}
