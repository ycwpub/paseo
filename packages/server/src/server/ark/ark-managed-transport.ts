import { ArkConnectionSchema, type ArkAgent } from "@getpaseo/protocol/ark-models";
import { ARK_SELECTED_MODEL_ENV, resolveArkLaunchModel } from "./ark-model-resolver.js";

export const ARK_PROJECT_ENV = {
  port: "PASEO_ARK_PROJECT_PORT",
  lease: "PASEO_ARK_PROJECT_LEASE",
  token: "PASEO_ARK_PROJECT_TOKEN",
} as const;
export const ARK_PROJECT_PATH = "/_paseo/ark/";

export async function acquireArkManagedTransport(
  env: NodeJS.ProcessEnv,
  id: string,
  agent: ArkAgent,
  modelIds: string[] = [],
) {
  const rawPort = env[ARK_PROJECT_ENV.port] ?? "";
  const port = Number(rawPort),
    lease = env[ARK_PROJECT_ENV.lease] ?? "",
    token = env[ARK_PROJECT_ENV.token] ?? "";
  if (
    !/^\d+$/.test(rawPort) ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^[a-f0-9]{32}$/.test(lease) ||
    !/^[a-f0-9]{64}$/.test(token)
  ) {
    throw new Error("Incomplete managed Ark Project transport");
  }
  // Never accept a supplied URL. The daemon lease is only usable on the kernel-allowed Project port.
  const root = `http://127.0.0.1:${port}${ARK_PROJECT_PATH}${lease}`;
  const request = (method: string) =>
    fetch(`${root}/config`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  try {
    const response = await request("GET");
    if (!response.ok) throw new Error();
    const payload = (await response.json()) as {
      connection: unknown;
      agent: unknown;
      modelId: unknown;
    };
    const connection = ArkConnectionSchema.parse(payload.connection);
    if (typeof payload.modelId !== "string" || payload.agent !== agent) throw new Error();
    const selection = resolveArkLaunchModel({
      connections: { [connection.id]: connection },
      connectionId: id,
      agent,
      modelIds,
      canonicalModelId: env[ARK_SELECTED_MODEL_ENV],
    });
    if (
      selection.modelId !== payload.modelId ||
      selection.connection.endpoint !== connection.endpoint
    )
      throw new Error();
    return {
      connection,
      modelId: payload.modelId,
      baseUrl: `${root}/v1`,
      token,
      close: async () => {
        await request("DELETE").catch(() => {});
      },
    };
  } catch {
    throw new Error("Managed Ark Project lease is unavailable or does not match this launch");
  }
}
