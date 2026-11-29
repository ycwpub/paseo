import {
  createDefaultExternalProxyRules,
  type MutableDaemonConfig,
} from "@getpaseo/protocol/messages";

const DEFAULT_LOCAL_RELAY_LISTEN = "0.0.0.0:6769";

/**
 * Daemons and cached responses from older releases can omit relay fields that
 * are required by the current protocol type. Normalize at the cache boundary
 * so every consumer receives the current shape.
 */
export function normalizeMutableDaemonConfig(config: MutableDaemonConfig): MutableDaemonConfig {
  const relay: Record<string, unknown> = isRecord(config.relay) ? config.relay : {};
  const local: Record<string, unknown> = isRecord(relay.local) ? relay.local : {};

  return {
    ...config,
    externalProxy: normalizeExternalProxy(config.externalProxy),
    toolAudit: {
      enabled: config.toolAudit?.enabled === true,
      rules: Array.isArray(config.toolAudit?.rules) ? config.toolAudit.rules : [],
      ...(config.toolAudit?.hook ? { hook: config.toolAudit.hook } : {}),
    },
    agentHooks: {
      enabled: config.agentHooks?.enabled === true,
      hooks: Array.isArray(config.agentHooks?.hooks) ? config.agentHooks.hooks : [],
    },
    relay: {
      ...relay,
      endpoints: Array.isArray(relay.endpoints)
        ? (relay.endpoints as MutableDaemonConfig["relay"]["endpoints"])
        : [],
      pairingBaseUrls: Array.isArray(relay.pairingBaseUrls)
        ? (relay.pairingBaseUrls as MutableDaemonConfig["relay"]["pairingBaseUrls"])
        : [],
      local: {
        ...local,
        enabled: typeof local.enabled === "boolean" ? local.enabled : false,
        listen:
          typeof local.listen === "string" && local.listen.trim().length > 0
            ? local.listen
            : DEFAULT_LOCAL_RELAY_LISTEN,
      },
    },
  };
}

function normalizeExternalProxy(
  config: MutableDaemonConfig["externalProxy"] | undefined,
): MutableDaemonConfig["externalProxy"] {
  const rules = config?.rules === undefined ? createDefaultExternalProxyRules() : config.rules;
  return {
    enabled: config?.enabled === true,
    ...(typeof config?.captureHttpsPaths === "boolean"
      ? { captureHttpsPaths: config.captureHttpsPaths }
      : {}),
    ...(config?.httpsControlLevel === "weak" || config?.httpsControlLevel === "strong"
      ? { httpsControlLevel: config.httpsControlLevel }
      : {}),
    rules: Array.isArray(rules) ? rules : [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
