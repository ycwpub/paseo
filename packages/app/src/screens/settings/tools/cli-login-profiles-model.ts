import type { CliLoginProfile, CliLoginState } from "@getpaseo/protocol/tools/cli-login-profiles";

export const CLI_LOGIN_PROFILE_OPERATIONS = ["status", "login", "refresh", "credential"] as const;
export type CliLoginProfileOperation = (typeof CLI_LOGIN_PROFILE_OPERATIONS)[number];

export function cliLoginProfilesQueryKey(serverId: string) {
  return ["cli-login-profiles", serverId] as const;
}

export interface CliLoginCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  loginState?: CliLoginState;
}

export function cliLoginStatusBadgeKey(
  result: (CliLoginCommandResult & { operation: CliLoginProfileOperation }) | null,
) {
  if (result?.loginState) {
    return (
      {
        authenticated: "statusOk",
        unauthenticated: "statusLoggedOut",
        pending: "statusPending",
        unknown: "statusUnknown",
      } as const
    )[result.loginState];
  }
  if (result?.operation !== "status") return "statusUnknown";
  return result.exitCode === 0 ? "statusOk" : "statusError";
}

export interface CliLoginProfileGateway {
  listCliLoginProfiles(): Promise<{
    profiles: CliLoginProfile[];
    configPath: string;
    configError: string | null;
    error: string | null;
  }>;
  saveCliLoginProfile(profile: CliLoginProfile): Promise<{
    profile: CliLoginProfile | null;
    error: string | null;
  }>;
  deleteCliLoginProfile(id: string): Promise<{ id: string; error: string | null }>;
  runCliLoginProfile(
    id: string,
    operation: CliLoginProfileOperation,
  ): Promise<{
    id: string;
    operation: CliLoginProfileOperation;
    result: CliLoginCommandResult | null;
    error: string | null;
  }>;
}

/** 将可能的凭证（长 token 等）脱敏为 `前4…后4`。 */
export function maskSecrets(value: string): string {
  return value.replace(/[A-Za-z0-9_\-./=]{20,}/g, (secret) =>
    secret.length <= 8 ? "••••••••" : `${secret.slice(0, 4)}…${secret.slice(-4)}`,
  );
}

export function parseArgsField(value: string): string[] {
  return value
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
}

export function formatArgsField(args: string[]): string {
  return args.join(" ");
}
