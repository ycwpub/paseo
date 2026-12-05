import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { DAEMON_PERMISSIONS, type DaemonPermission } from "@getpaseo/protocol/messages";
import {
  type PermissionRequirement,
  requiredPermissionForInbound,
  requiredPermissionForOutbound,
} from "./operation-permissions.js";

export { DAEMON_PERMISSIONS, type DaemonPermission };

const daemonPermissionSet: ReadonlySet<string> = new Set(DAEMON_PERMISSIONS);

export function isDaemonPermission(value: string): value is DaemonPermission {
  return daemonPermissionSet.has(value);
}

export function parseDaemonPermissions(values: readonly string[]): DaemonPermission[] {
  const permissions = [...new Set(values)];
  if (!permissions.every(isDaemonPermission)) throw new Error("Invalid daemon permission");
  return permissions;
}

export const OWNER_PERMISSIONS: readonly DaemonPermission[] = DAEMON_PERMISSIONS;

export function isSessionRpcAllowed(scopes: readonly string[], rpcName: string): boolean {
  return scopes.some((scope) => {
    if (scope === "*" || scope === rpcName) {
      return true;
    }
    if (!scope.endsWith(".*")) {
      return false;
    }
    return rpcName.startsWith(scope.slice(0, -1));
  });
}

export class SessionAuthorization {
  private permissions: ReadonlySet<DaemonPermission>;
  private scopes: readonly string[] | undefined;

  constructor(permissions: readonly DaemonPermission[], scopes?: readonly string[]) {
    this.permissions = new Set(permissions);
    this.scopes = scopes ? [...scopes] : undefined;
  }

  allowsInbound(message: Pick<SessionInboundMessage, "type">): boolean {
    return (
      this.allowsScope(message.type) && this.allows(requiredPermissionForInbound(message.type))
    );
  }

  allowsOutbound(message: SessionOutboundMessage): boolean {
    return (
      (message.type === "rpc_error" || this.allowsScope(message.type)) &&
      this.allows(requiredPermissionForOutbound(message))
    );
  }

  replaceScopes(scopes: readonly string[]): void {
    this.scopes = [...scopes];
  }

  replacePermissions(permissions: readonly DaemonPermission[]): void {
    this.permissions = new Set(permissions);
  }

  listPermissions(): DaemonPermission[] {
    return [...this.permissions];
  }

  allowsPermission(permission: DaemonPermission): boolean {
    return this.permissions.has(permission);
  }

  private allowsScope(rpcName: string): boolean {
    return this.scopes === undefined || isSessionRpcAllowed(this.scopes, rpcName);
  }

  private allows(requirement: PermissionRequirement): boolean {
    if (requirement === null) return true;
    if (typeof requirement === "string") return this.permissions.has(requirement);
    if (Array.isArray(requirement)) {
      return requirement.some((permission) => this.permissions.has(permission));
    }
    return (requirement as { readonly all: readonly DaemonPermission[] }).all.every((permission) =>
      this.permissions.has(permission),
    );
  }
}

const LEGACY_HUB_EXECUTION_SCOPE = "hub.execution.*";

export function permissionsForLegacyHubScopes(
  scopes: readonly string[],
): readonly DaemonPermission[] {
  // COMPAT(semanticHubPermissions): added in v0.7, remove after Hub enrollment uses permissions.
  return scopes.includes(LEGACY_HUB_EXECUTION_SCOPE) ? ["hub.execute"] : [];
}
