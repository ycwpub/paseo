import { z } from "zod";

export const CliLoginProfileSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/, "CLI ID 只能由小写字母、数字和连字符组成，且以字母开头"),
  name: z.string().trim().min(1, "名称不能为空"),
  command: z.string().trim().min(1, "可执行命令不能为空"),
  // COMPAT(cliLoginBytedcli): added in v0.19.2, remove gate after 2027-06-16.
  adapter: z.literal("bytedcli").optional(),
  // COMPAT(cliLoginCustomAdapters): added in v0.19.2, remove gate after 2027-06-17.
  customAdapter: z
    .object({
      name: z.string().trim().min(1, "适配器名称不能为空").max(100),
      code: z
        .string()
        .trim()
        .min(1, "解析脚本不能为空")
        .max(64 * 1024),
    })
    .optional(),
  statusArgs: z.array(z.string().min(1, "参数不能为空")).min(1, "查询登录态的命令参数不能为空"),
  loginArgs: z.array(z.string().min(1, "参数不能为空")).min(1, "登录命令参数不能为空"),
  refreshArgs: z.array(z.string().min(1, "参数不能为空")).default([]),
  credentialArgs: z.array(z.string().min(1, "参数不能为空")).default([]),
});
export type CliLoginProfile = z.infer<typeof CliLoginProfileSchema>;

export type CliLoginProfileOperation = "status" | "login" | "refresh" | "credential";
export const CliLoginStateSchema = z.enum([
  "authenticated",
  "unauthenticated",
  "pending",
  "unknown",
]);
export type CliLoginState = z.infer<typeof CliLoginStateSchema>;

/** Official commands; the Host supplies the private completion token on refresh. */
export function createBytedcliLoginProfile(command = "bytedcli"): CliLoginProfile {
  const prefix = ["--no-auto-upgrade", "--json", "auth"];
  return {
    id: "bytedcli",
    name: "bytedcli",
    command,
    adapter: "bytedcli",
    statusArgs: [...prefix, "status"],
    loginArgs: [...prefix, "login", "--begin"],
    refreshArgs: [...prefix, "status", "--force-refresh"],
    credentialArgs: [...prefix, "status"],
  };
}

export const CliLoginProfilesConfigSchema = z
  .object({
    profiles: z
      .array(CliLoginProfileSchema)
      .refine(
        (profiles) => new Set(profiles.map((profile) => profile.id)).size === profiles.length,
        "CLI ID 不能重复",
      ),
  })
  .strict();

export interface CliLoginCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  loginState?: CliLoginState;
}

// ---- RPC：列出配置 ----
export const CliLoginProfilesListRequestSchema = z.object({
  type: z.literal("daemon.cli_login_profiles.list.request"),
  requestId: z.string(),
});
export const CliLoginProfilesListResponseSchema = z.object({
  type: z.literal("daemon.cli_login_profiles.list.response"),
  payload: z.object({
    requestId: z.string(),
    profiles: z.array(CliLoginProfileSchema),
    configPath: z.string(),
    configError: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

// ---- RPC：保存（新增或更新）----
export const CliLoginProfileSaveRequestSchema = z.object({
  type: z.literal("daemon.cli_login_profile.save.request"),
  requestId: z.string(),
  profile: CliLoginProfileSchema,
});
export const CliLoginProfileSaveResponseSchema = z.object({
  type: z.literal("daemon.cli_login_profile.save.response"),
  payload: z.object({
    requestId: z.string(),
    profile: CliLoginProfileSchema.nullable(),
    error: z.string().nullable(),
  }),
});

// ---- RPC：删除 ----
export const CliLoginProfileDeleteRequestSchema = z.object({
  type: z.literal("daemon.cli_login_profile.delete.request"),
  requestId: z.string(),
  id: z.string(),
});
export const CliLoginProfileDeleteResponseSchema = z.object({
  type: z.literal("daemon.cli_login_profile.delete.response"),
  payload: z.object({
    requestId: z.string(),
    id: z.string(),
    error: z.string().nullable(),
  }),
});

// ---- RPC：执行命令（status/login/refresh/credential 共用）----
export const CliLoginProfileRunRequestSchema = z.object({
  type: z.literal("daemon.cli_login_profile.run.request"),
  requestId: z.string(),
  id: z.string(),
  operation: z.enum(["status", "login", "refresh", "credential"]),
});
export const CliLoginProfileRunResponseSchema = z.object({
  type: z.literal("daemon.cli_login_profile.run.response"),
  payload: z.object({
    requestId: z.string(),
    id: z.string(),
    operation: z.enum(["status", "login", "refresh", "credential"]),
    result: z
      .object({
        exitCode: z.number().nullable(),
        stdout: z.string(),
        stderr: z.string(),
        error: z.string().nullable(),
        loginState: CliLoginStateSchema.optional(),
      })
      .nullable(),
    error: z.string().nullable(),
  }),
});
