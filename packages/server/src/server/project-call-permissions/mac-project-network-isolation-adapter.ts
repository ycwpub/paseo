import type { ProjectNetworkIsolationAdapter } from "./project-network-enforcer.js";
import type { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import type { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import { inspectMacSeatbeltCapability } from "./mac-seatbelt-capability.js";
import { httpsInspectionCaEnvironment, type HttpsInspectionTrustPaths } from "./project-mitm-ca.js";
import { PROJECT_NETWORK_ENV } from "../../utils/project-network-process.js";

export interface MacProjectNetworkIsolationAdapterOptions {
  platform?: NodeJS.Platform;
  externalProxyAvailable?: boolean;
  inspect?: typeof inspectMacSeatbeltCapability;
  proxyServer?: Pick<ProjectEgressProxyServer, "start">;
  credentials?: Pick<ProjectEgressProxyCredentials, "issue">;
  httpsInspectionTrust?: HttpsInspectionTrustPaths;
}

export class MacProjectNetworkIsolationAdapter implements ProjectNetworkIsolationAdapter {
  public constructor(private readonly options: MacProjectNetworkIsolationAdapterOptions) {}

  private async inspect() {
    if (
      (this.options.platform ?? process.platform) !== "darwin" ||
      this.options.externalProxyAvailable !== true
    ) {
      return { available: false, reason: "macOS Project 网络隔离未配置" };
    }
    return (this.options.inspect ?? inspectMacSeatbeltCapability)();
  }

  public async status(_projectId: string): Promise<"active" | "unavailable"> {
    try {
      return (await this.inspect()).available ? "active" : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  public async prepare(input: {
    projectId: string;
    workspaceId?: string;
    source: string;
  }): Promise<Record<string, string>> {
    const status = await this.inspect();
    if (!status.available) throw new Error(status.reason);
    if (!this.options.proxyServer || !this.options.credentials) {
      throw new Error("macOS Project 网络代理未配置");
    }
    const proxy = await this.options.proxyServer.start();
    const credential = this.options.credentials.issue({
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : { projectId: input.projectId }),
      source: input.source,
      ...(this.options.httpsInspectionTrust ? { trustsHttpsInspectionCa: true } : {}),
    });
    return {
      [PROJECT_NETWORK_ENV.enabled]: "1",
      [PROJECT_NETWORK_ENV.proxyPort]: String(proxy.port),
      [PROJECT_NETWORK_ENV.proxyToken]: credential.token,
      ...httpsInspectionCaEnvironment(this.options.httpsInspectionTrust),
    };
  }
}
