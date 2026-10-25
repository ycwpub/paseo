import { z } from "zod";

export const LINUX_HELPER_INSTALL_PATH = "/usr/local/libexec/paseo/paseo-network-helper";

export const HelperInstallTaskSchema = z
  .object({
    id: z.string().uuid(),
    phase: z.enum([
      "preparing",
      "awaiting_authorization",
      "installing",
      "succeeded",
      "failed",
      "cancelled",
    ]),
    error: z.string().nullable(),
    exitCode: z.number().int().nullable().optional(),
  })
  .strict();

export const HelperInstallStateSchema = z
  .object({
    supported: z.boolean(),
    ready: z.boolean(),
    path: z.string().nullable(),
    reason: z.string(),
    installationBlockedReason: z.string().nullable().optional(),
    task: HelperInstallTaskSchema.nullable(),
  })
  .strict();

export type HelperInstallState = z.infer<typeof HelperInstallStateSchema>;
export type HelperInstallTask = z.infer<typeof HelperInstallTaskSchema>;

export const HelperInstallStatusRequestSchema = z
  .object({
    type: z.literal("security.helper.status.request"),
    requestId: z.string(),
  })
  .strict();

export const HelperInstallStartRequestSchema = z
  .object({
    type: z.literal("security.helper.install.request"),
    requestId: z.string(),
  })
  .strict();

export const HelperInstallSubscribeRequestSchema = z
  .object({
    type: z.literal("security.helper.subscribe.request"),
    requestId: z.string(),
    taskId: z.string().uuid(),
  })
  .strict();

export const HelperInstallCancelRequestSchema = z
  .object({
    type: z.literal("security.helper.cancel.request"),
    requestId: z.string(),
    taskId: z.string().uuid(),
  })
  .strict();

const payload = z
  .object({
    requestId: z.string(),
    state: HelperInstallStateSchema.nullable(),
    error: z.string().nullable(),
  })
  .strict();

export const HelperInstallStatusResponseSchema = z.object({
  type: z.literal("security.helper.status.response"),
  payload,
});
export const HelperInstallStartResponseSchema = z.object({
  type: z.literal("security.helper.install.response"),
  payload,
});
export const HelperInstallSubscribeResponseSchema = z.object({
  type: z.literal("security.helper.subscribe.response"),
  payload,
});
export const HelperInstallCancelResponseSchema = z.object({
  type: z.literal("security.helper.cancel.response"),
  payload,
});
