import { z } from "zod";
import type { StoredAgentRecord } from "./agent-storage.js";
import { isDeepStrictEqual } from "node:util";

export const resumeIdentityGroups = [
  ["FEISHU_BOT_APP_ID", "FEISHU_APP_ID", "LARK_CLI_APP_ID"],
  ["LARKSUITE_CLI_APP_ID"],
  ["FEISHU_BOT_ID", "LARK_BOT_ID"],
  ["FEISHU_BOT_OPEN_ID", "LARK_BOT_OPEN_ID"],
  ["LARKSUITE_CLI_USER_OPEN_ID", "FEISHU_USER_OPEN_ID", "LARK_USER_OPEN_ID"],
  ["LARKSUITE_CLI_USER_ID", "FEISHU_USER_ID", "LARK_USER_ID"],
  ["BYTEDCLI_PROFILE", "PASEO_BAMBOO_BYTEDCLI_PROFILE"],
  ["BYTEDCLI_CONFIG_DIR"],
  ["LARK_CLI_PROFILE"],
] as const;

export const resumeCredentialKeys = [
  "FEISHU_BOT_APP_SECRET",
  "FEISHU_APP_SECRET",
  "LARK_CLI_APP_SECRET",
  "LARKSUITE_CLI_APP_SECRET",
  "LARKSUITE_CLI_TENANT_ACCESS_TOKEN",
  "LARKSUITE_CLI_USER_ACCESS_TOKEN",
  "LARK_CLI_USER_ACCESS_TOKEN",
  "FEISHU_USER_ACCESS_TOKEN",
] as const;

const identityKeys = resumeIdentityGroups.flat();
export const AgentLaunchIdentitySchema = z
  .object({
    source: z.literal("provider-final-env-v1"),
    identities: z.partialRecord(z.enum(identityKeys), z.string()),
    channels: z.array(z.enum(resumeCredentialKeys)),
    binding: z
      .object({ provider: z.string(), sessionId: z.string(), nativeHandle: z.string().optional() })
      .strict()
      .optional(),
  })
  .strict();

export type AgentLaunchIdentity = z.infer<typeof AgentLaunchIdentitySchema>;

/** Persist only the explicit whitelist. Secrets, hashes and unrelated environment never enter it. */
export function extractAgentLaunchIdentity(env: Record<string, string>): AgentLaunchIdentity {
  return {
    source: "provider-final-env-v1",
    identities: Object.fromEntries(
      identityKeys.filter((key) => env[key]).map((key) => [key, env[key]!]),
    ),
    channels: resumeCredentialKeys.filter((key) => Boolean(env[key]?.trim())),
  };
}

/** Presence sentinels are for validation only; never pass this to a provider. */
export function launchIdentityEnvironment(identity: AgentLaunchIdentity): Record<string, string> {
  return {
    ...identity.identities,
    ...Object.fromEntries(identity.channels.map((key) => [key, "known-original-channel"])),
  };
}

export function preserveAgentLaunchIdentity(
  record: StoredAgentRecord,
  existing: StoredAgentRecord | null | undefined,
  explicit: AgentLaunchIdentity | undefined,
): AgentLaunchIdentity | undefined {
  if (explicit) return bindAgentLaunchIdentity(explicit, record.persistence);
  if (!existing) return undefined;
  const before = existing.persistence;
  const after = record.persistence;
  if (
    before?.provider !== after?.provider ||
    before?.sessionId !== after?.sessionId ||
    !isDeepStrictEqual(before?.nativeHandle, after?.nativeHandle)
  )
    return undefined;
  return existing.launchIdentity;
}

export function bindAgentLaunchIdentity(
  identity: AgentLaunchIdentity,
  persistence: StoredAgentRecord["persistence"],
): AgentLaunchIdentity {
  if (
    !persistence ||
    (persistence.nativeHandle !== undefined && typeof persistence.nativeHandle !== "string")
  )
    return identity;
  return {
    ...identity,
    binding: {
      provider: persistence.provider,
      sessionId: persistence.sessionId,
      ...(typeof persistence.nativeHandle === "string"
        ? { nativeHandle: persistence.nativeHandle }
        : {}),
    },
  };
}

export function hasHistoricalLaunchIdentity(record: StoredAgentRecord): boolean {
  const binding = record.launchIdentity?.binding;
  const persistence = record.persistence;
  return Boolean(
    binding &&
    persistence &&
    binding.provider === persistence.provider &&
    binding.sessionId === persistence.sessionId &&
    binding.nativeHandle === persistence.nativeHandle,
  );
}
