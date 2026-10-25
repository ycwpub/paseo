import type { ProjectNetworkIsolationAdapter } from "./project-network-enforcer.js";
import type { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import type { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";

export class ProjectProxyRecorder {
  public constructor(
    private readonly options: {
      proxyServer: Pick<ProjectEgressProxyServer, "start">;
      credentials: Pick<ProjectEgressProxyCredentials, "issueForProcess">;
    },
  ) {}

  public async prepare(
    input: Parameters<ProjectNetworkIsolationAdapter["prepare"]>[0],
  ): Promise<Record<string, string>> {
    const address = await this.options.proxyServer.start();
    const credential = this.options.credentials.issueForProcess({
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : { projectId: input.projectId }),
      source: input.source,
    });
    const proxy = `http://paseo:${credential.token}@127.0.0.1:${address.port}`;
    return {
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      ALL_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
      all_proxy: proxy,
      // Keep daemon control connections and local development services direct.
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
      NODE_USE_ENV_PROXY: "1",
    };
  }
}
