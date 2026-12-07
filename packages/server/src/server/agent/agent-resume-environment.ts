import type { AgentPersistenceHandle } from "./agent-sdk-types.js";
import type { StoredAgentRecord } from "./agent-storage.js";
import { isDeepStrictEqual } from "node:util";
import {
  resumeIdentityGroups as identityGroups,
  resumeCredentialKeys,
} from "./agent-launch-identity.js";

export class OriginalAgentRecoveryError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Original parent run admission blocked", {
      cause,
    });
    this.name = "OriginalAgentRecoveryError";
  }
}

export function isOriginalAgentRecovery(
  options:
    | { env?: Record<string, string>; expectedPersistence?: AgentPersistenceHandle }
    | undefined,
): boolean {
  return Boolean(options?.env || options?.expectedPersistence);
}

// Aliases selecting the same application must not allow an identity swap by introducing a new key.
const oauthActorKeys = [
  "LARKSUITE_CLI_USER_OPEN_ID",
  "FEISHU_USER_OPEN_ID",
  "LARK_USER_OPEN_ID",
  "LARKSUITE_CLI_USER_ID",
  "FEISHU_USER_ID",
  "LARK_USER_ID",
] as const;

function assertStableIdentityGroups(
  original: Record<string, string> | undefined,
  temporary: Record<string, string>,
): void {
  for (const keys of identityGroups) {
    const identities = keys.map((key) => original?.[key]).filter((value) => Boolean(value));
    if (new Set(identities).size > 1) {
      throw new Error("Original parent identity/profile aliases conflict; restore its binding");
    }
    for (const key of keys) {
      if (temporary[key] && identities.length === 0) {
        throw new Error(`Original parent identity is unknown (${key}); restore its binding`);
      }
      if (Object.hasOwn(temporary, key) && identities.some((value) => value !== temporary[key])) {
        throw new Error(`Original parent identity/profile cannot change (${key})`);
      }
    }
  }
}

function assertOAuthActorBound(
  original: Record<string, string> | undefined,
  temporary: Record<string, string>,
): void {
  for (const key of [
    "LARKSUITE_CLI_USER_ACCESS_TOKEN",
    "LARK_CLI_USER_ACCESS_TOKEN",
    "FEISHU_USER_ACCESS_TOKEN",
  ]) {
    if (Object.hasOwn(temporary, key) && (!original?.[key]?.trim() || !temporary[key]?.trim())) {
      throw new Error("Original parent OAuth identity/channel is unknown or changed");
    }
    if (
      temporary[key] &&
      temporary[key] !== original?.[key] &&
      !oauthActorKeys.some((actorKey) => original?.[actorKey])
    ) {
      throw new Error("Original parent OAuth identity is unknown; restore its actor binding");
    }
  }
}

function hasIdentity(
  original: Record<string, string> | undefined,
  keys: readonly string[],
): boolean {
  return keys.some((key) => Boolean(original?.[key]));
}

function assertAppCredentialsBound(
  original: Record<string, string> | undefined,
  temporary: Record<string, string>,
): void {
  const hasApp = hasIdentity(original, identityGroups[0]);
  const hasProfile = hasIdentity(original, identityGroups[6]);
  for (const key of ["FEISHU_BOT_APP_SECRET", "FEISHU_APP_SECRET", "LARK_CLI_APP_SECRET"]) {
    if (Object.hasOwn(temporary, key) && (!original?.[key]?.trim() || !temporary[key]?.trim())) {
      throw new Error(
        "Original parent App/Profile identity/credential channel is unknown or changed",
      );
    }
    if (temporary[key] && temporary[key] !== original?.[key] && (!hasApp || !hasProfile)) {
      throw new Error("Original parent App/Profile identity is unknown; restore its binding");
    }
  }
}

function assertLarkSuiteCredentialsBound(
  original: Record<string, string> | undefined,
  temporary: Record<string, string>,
): void {
  const hasApp = hasIdentity(original, identityGroups[1]);
  const hasProfile = hasIdentity(original, identityGroups[6]);
  for (const key of ["LARKSUITE_CLI_APP_SECRET", "LARKSUITE_CLI_TENANT_ACCESS_TOKEN"]) {
    if (Object.hasOwn(temporary, key) && (!original?.[key]?.trim() || !temporary[key]?.trim())) {
      throw new Error(
        "Original parent App/Profile identity/credential channel is unknown or changed",
      );
    }
    if (Object.hasOwn(temporary, key) && temporary[key] && (!hasApp || !hasProfile)) {
      throw new Error("Original parent App/Profile identity is unknown; restore its binding");
    }
  }
}

export function assertOriginalProviderSession(
  expected: AgentPersistenceHandle,
  session: { provider: string; describePersistence(): AgentPersistenceHandle | null },
): void {
  const actual = session.describePersistence();
  if (
    session.provider !== expected.provider ||
    !actual ||
    actual.provider !== expected.provider ||
    actual.sessionId !== expected.sessionId ||
    actual.nativeHandle !== expected.nativeHandle
  ) {
    throw new Error("Provider did not return the original parent persistence session");
  }
}

export function assertResumeRecordUnchanged(
  original: StoredAgentRecord,
  latest: StoredAgentRecord | null | undefined,
): void {
  if (!isDeepStrictEqual(original, latest)) {
    throw new Error("Original parent durable record changed during recovery");
  }
}

export function assertResumeLaunchEnvironment(
  original: Record<string, string> | undefined,
  actual: Record<string, string> | undefined,
  requested: Record<string, string> | undefined,
): void {
  mergeAgentResumeEnvironment(original, actual ?? {});
  for (const keys of identityGroups) {
    for (const key of keys) {
      if (original?.[key] && !actual?.[key]) {
        throw new Error("Original parent identity/profile missing from provider launch");
      }
    }
  }
  for (const key of resumeCredentialKeys) {
    if (Boolean(original?.[key]?.trim()) !== Boolean(actual?.[key]?.trim())) {
      throw new Error("Original parent credential channel changed in provider launch");
    }
  }
  for (const [key, value] of Object.entries(requested ?? {})) {
    if (/(?:SECRET|TOKEN)/.test(key) && actual?.[key] !== value) {
      throw new Error("Requested rotated credential was replaced in provider launch");
    }
  }
}

export function assertDurableResumeIdentity(
  durable: Record<string, string> | undefined,
  actual: Record<string, string> | undefined,
): void {
  assertStableIdentityGroups(durable, {});
  for (const keys of identityGroups) {
    const known = keys.map((key) => durable?.[key]).find(Boolean);
    if (!known) continue;
    const captured = keys.map((key) => actual?.[key]).filter(Boolean);
    if (captured.length === 0 || captured.some((value) => value !== known)) {
      throw new Error(
        "Original parent durable identity/profile differs from actual provider launch",
      );
    }
  }
}

export function mergeAgentResumeEnvironment(
  original: Record<string, string> | undefined,
  temporary: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!temporary) return original ? { ...original } : undefined;
  assertStableIdentityGroups(original, temporary);
  assertOAuthActorBound(original, temporary);
  assertAppCredentialsBound(original, temporary);
  assertLarkSuiteCredentialsBound(original, temporary);
  return { ...original, ...temporary };
}

interface OriginalResumePersistenceInput {
  agentId: string;
  provider: string;
  expected: AgentPersistenceHandle;
  actual: AgentPersistenceHandle | null;
  record: StoredAgentRecord | null | undefined;
  allowArchived?: boolean;
}

export function assertOriginalResumePersistence(input: OriginalResumePersistenceInput): void {
  const { agentId, provider, expected, actual, record } = input;
  if (
    !expected.sessionId.trim() ||
    expected.provider !== provider ||
    !actual ||
    actual.provider !== expected.provider ||
    actual.sessionId !== expected.sessionId ||
    actual.nativeHandle !== expected.nativeHandle ||
    !record ||
    record.id !== agentId ||
    record.provider !== provider ||
    record.persistence?.provider !== expected.provider ||
    record.persistence.sessionId !== expected.sessionId ||
    record.persistence.nativeHandle !== expected.nativeHandle ||
    (!input.allowArchived && record.archivedAt)
  ) {
    throw new Error("Original parent has no trustworthy unarchived provider persistence session");
  }
}
