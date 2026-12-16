import { z } from "zod";

export const BytedcliLarkAuthStatusSchema = z.object({
  installed: z.boolean(),
  loggedIn: z.boolean(),
  state: z.enum(["not_installed", "ready", "needs_authorization", "needs_refresh", "error"]),
  message: z.string(),
  userName: z.string().nullable(),
});

export type BytedcliLarkAuthStatus = z.infer<typeof BytedcliLarkAuthStatusSchema>;

export const BytedcliLarkAuthStatusRequestSchema = z.object({
  type: z.literal("daemon.bytedcli_lark_auth.status.request"),
  requestId: z.string(),
});

export const BytedcliLarkAuthStatusResponseSchema = z.object({
  type: z.literal("daemon.bytedcli_lark_auth.status.response"),
  payload: z.object({
    requestId: z.string(),
    status: BytedcliLarkAuthStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const BytedcliLarkAuthStartRequestSchema = z.object({
  type: z.literal("daemon.bytedcli_lark_auth.start.request"),
  requestId: z.string(),
});

export const BytedcliLarkAuthStartResponseSchema = z.object({
  type: z.literal("daemon.bytedcli_lark_auth.start.response"),
  payload: z.object({
    requestId: z.string(),
    status: BytedcliLarkAuthStatusSchema.nullable(),
    authorizationUrl: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const BytedcliLarkAuthVerifyRequestSchema = z.object({
  type: z.literal("daemon.bytedcli_lark_auth.verify.request"),
  requestId: z.string(),
});

export const BytedcliLarkAuthVerifyResponseSchema = z.object({
  type: z.literal("daemon.bytedcli_lark_auth.verify.response"),
  payload: z.object({
    requestId: z.string(),
    status: BytedcliLarkAuthStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});
