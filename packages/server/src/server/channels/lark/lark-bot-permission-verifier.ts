import { Client, Domain } from "@larksuiteoapi/node-sdk";
import type { LarkBotApplicationRequirements } from "@getpaseo/protocol/channel/lark/rpc-schemas";
import type { Logger } from "pino";
import { buildLarkBotApplicationRequirements } from "./lark-bot-capability-requirements.js";
import { createLarkSdkLogger } from "./lark-sdk-logger.js";
import { larkClientTokenCache } from "./lark-client-token-cache.js";

interface GrantedScope {
  scope_name: string;
  scope_type: "tenant" | "user";
  grant_status: number;
}

export interface MissingLarkBotPermissions {
  tenantScopes: string[];
  userScopes: string[];
}

// Only equivalent or broader permissions documented for these same-identity
// APIs are accepted. Never infer coverage from scope prefixes or another identity.
const GRANTED_ALTERNATIVES: Readonly<Record<string, readonly string[]>> = {
  "im:message:readonly": ["im:message"],
  "im:message.p2p_msg:readonly": ["im:message.p2p_msg"],
  "im:chat.members:read": ["im:chat", "im:chat:readonly", "im:chat.group_info:readonly"],
  "im:chat:read": ["im:chat"],
};

export function findMissingLarkBotPermissions(
  scopes: readonly GrantedScope[],
  requirements: LarkBotApplicationRequirements = buildLarkBotApplicationRequirements(),
): MissingLarkBotPermissions {
  const missing = (identity: "tenant" | "user", required: readonly string[]) => {
    const granted = new Set(
      scopes
        .filter((scope) => scope.scope_type === identity && scope.grant_status === 1)
        .map((scope) => scope.scope_name),
    );
    return required.filter(
      (scope) =>
        !granted.has(scope) &&
        !(GRANTED_ALTERNATIVES[scope] ?? []).some((alternative) => granted.has(alternative)),
    );
  };
  return {
    tenantScopes: missing("tenant", requirements.tenantScopes),
    userScopes: missing("user", requirements.userScopes),
  };
}

/** This error contains locally declared scope names, never a remote API message. */
export class LarkBotPermissionVerificationError extends Error {
  constructor(readonly missing: MissingLarkBotPermissions) {
    const details = [
      missing.tenantScopes.length ? `机器人身份：${missing.tenantScopes.join("、")}` : "",
      missing.userScopes.length ? `用户身份：${missing.userScopes.join("、")}` : "",
    ].filter(Boolean);
    super(
      `飞书机器人尚未获批必需权限（${details.join("；")}）。请确认权限更新并等待管理员审批后重试。`,
    );
    this.name = "LarkBotPermissionVerificationError";
  }
}

function isGrantedScope(value: unknown): value is GrantedScope {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<GrantedScope>;
  return (
    typeof entry.scope_name === "string" &&
    (entry.scope_type === "tenant" || entry.scope_type === "user") &&
    typeof entry.grant_status === "number"
  );
}

export async function verifyLarkBotApplicationPermissions(
  config: { appId: string; appSecret: string; domain: "feishu" | "lark" },
  requirements: LarkBotApplicationRequirements = buildLarkBotApplicationRequirements(),
  logger?: Logger,
): Promise<MissingLarkBotPermissions> {
  let scopes: GrantedScope[];
  try {
    const client = new Client({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: config.domain === "lark" ? Domain.Lark : Domain.Feishu,
      cache: larkClientTokenCache,
      logger: createLarkSdkLogger(logger),
    });
    const response = await client.application.v6.scope.list({});
    const entries: unknown = response?.data?.scopes;
    if (response?.code !== 0 || !Array.isArray(entries) || !entries.every(isGrantedScope)) {
      throw new Error("Invalid scope response");
    }
    scopes = entries;
  } catch {
    // SDK failures can carry Axios headers and credentials. Do not retain a cause.
    throw new Error("无法核验飞书机器人获批权限，请检查应用凭证、网络与授权状态后重试");
  }
  const missing = findMissingLarkBotPermissions(scopes, requirements);
  if (missing.tenantScopes.length || missing.userScopes.length) {
    throw new LarkBotPermissionVerificationError(missing);
  }
  return missing;
}
