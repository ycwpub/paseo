import type {
  ResolveProjectNetworkProcessInput,
  ResolvedProjectNetworkProcess,
} from "./project-network-process.js";

export const MAC_SEATBELT_EXECUTABLE = "/usr/bin/sandbox-exec";

export function createMacSeatbeltProfile(port: number, servicePort?: number): string {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Invalid macOS proxy port");
  }
  if (
    servicePort !== undefined &&
    (!Number.isSafeInteger(servicePort) || servicePort < 1 || servicePort > 65_535)
  ) {
    throw new Error("Invalid macOS managed service port");
  }
  // No Unix socket or Mach-service exceptions: a local service could delegate egress.
  // SBPL accepts localhost (both IP families), but not a literal 127.0.0.1 host.
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    `(allow network-outbound (remote tcp "localhost:${port}"))`,
    "(deny mach-lookup)",
    "(deny process-info*)",
    "(allow process-info* (target self))",
    '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
    ...(servicePort === undefined
      ? []
      : [
          `(allow network-bind (local tcp "localhost:${servicePort}"))`,
          `(allow network-inbound (local tcp "localhost:${servicePort}"))`,
        ]),
  ].join("\n");
}

export function resolveMacSeatbeltProcess(
  input: ResolveProjectNetworkProcessInput,
): ResolvedProjectNetworkProcess {
  if (input.shell) {
    throw new Error("Project network isolation requires an explicit shell executable");
  }
  const rawPort = input.env.PASEO_PROJECT_PROXY_PORT ?? "";
  const port = Number(rawPort);
  const token = input.env.PASEO_PROJECT_PROXY_TOKEN ?? "";
  if (
    !/^\d+$/u.test(rawPort) ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    !/^[A-Za-z0-9_-]{16,128}$/u.test(token)
  ) {
    throw new Error("Incomplete macOS Project network isolation environment");
  }
  const env = { ...input.env };
  const rawServicePort = env.PASEO_PROJECT_NETWORK_SERVICE_PORT;
  const servicePort = rawServicePort === undefined ? undefined : Number(rawServicePort);
  // Descendants inherit the kernel sandbox; do not try to apply a nested sandbox.
  delete env.PASEO_PROJECT_NETWORK_ISOLATION;
  delete env.PASEO_PROJECT_PROXY_PORT;
  delete env.PASEO_PROJECT_PROXY_TOKEN;
  delete env.PASEO_LINUX_NETWORK_HELPER_PATH;
  delete env.PASEO_PROJECT_NETWORK_SERVICE_PORT;
  const proxy = `http://paseo:${token}@127.0.0.1:${port}`;
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ]) {
    env[key] = proxy;
  }
  env.NO_PROXY = "";
  env.no_proxy = "";
  env.NODE_USE_ENV_PROXY = "1";
  return {
    command: MAC_SEATBELT_EXECUTABLE,
    args: ["-p", createMacSeatbeltProfile(port, servicePort), input.command, ...input.args],
    env,
  };
}
