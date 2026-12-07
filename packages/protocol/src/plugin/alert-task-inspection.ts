import { z } from "zod";

// These are public metadata, never an environment/config dump.
export const AlertTaskAuthBindingSchema = z.object({
  source: z.enum(["task_creation", "original_agent_launch", "current_config", "unknown"]),
  appId: z.string().max(256).nullable(),
  botId: z.string().max(256).nullable(),
  botSource: z.enum(["existing", "custom", "unknown"]),
  credentialId: z.string().max(256).nullable(),
  channel: z.enum(["bot", "user", "unknown"]),
  bytedcliProfile: z.string().max(256).nullable(),
  larkCliProfile: z.string().max(256).nullable(),
  credentialRevision: z.string().max(128).nullable(),
  actorOpenId: z.string().max(256).nullable(),
  expiresAt: z.string().max(64).nullable(),
});
export type AlertTaskAuthBinding = z.infer<typeof AlertTaskAuthBindingSchema>;

export const AlertTaskOriginalResourcesSchema = z.object({
  attributionRecordRoot: z
    .object({
      kind: z.literal("wiki"),
      url: z.string().max(2048),
      nodeToken: z.string().max(256),
    })
    .optional(),
  workspaceId: z.string().max(256).optional(),
  workspaceCwd: z.string().max(4096).optional(),
  resultDirectory: z.string().max(4096).optional(),
  workItemsFile: z.string().max(4096).optional(),
  originalArtifactAttempt: z.number().int().positive().optional(),
  workflowAgentId: z.string().min(1).max(256).optional(),
  workflow: z
    .object({
      mode: z.enum(["single", "batch"]),
      cwd: z.string().max(4096),
      resultDirectory: z.string().max(4096),
      workItemsFile: z.string().max(4096),
      prepareFile: z.string().max(4096).optional(),
      dateKeys: z.array(z.string().regex(/^\d{8}$/u)).optional(),
    })
    .optional(),
  stageAgents: z
    .array(
      z.object({
        stage: z.enum(["investigation", "sop_summary", "review"]),
        round: z.number().int().positive(),
        agentId: z.string().min(1).max(256),
      }),
    )
    .max(9)
    .optional(),
  recordWorkflowRefs: z
    .object({
      baseToken: z.string().max(256),
      tableId: z.string().max(256),
      parentWikiToken: z.string().max(256),
      targetSpaceId: z.string().max(256),
    })
    .optional(),
});
export type AlertTaskOriginalResources = z.infer<typeof AlertTaskOriginalResourcesSchema>;

export const AlertTaskCheckResultSchema = z.object({
  status: z.enum(["not_checked", "not_checkable", "unknown", "verified", "mismatch", "failed"]),
  code: z.enum([
    "not_requested",
    "original_binding_unknown",
    "original_resource_unknown",
    "current_identity_unavailable",
    "identity_mismatch",
    "identity_unproven",
    "read_ok",
    "identity_verified",
    "network_ok",
    "permission_denied",
    "scope_missing",
    "token_expired",
    "network_denied",
    "network_failed",
    "cli_unavailable",
    "cli_failed",
    "invalid_output",
  ]),
});
export type AlertTaskCheckResult = z.infer<typeof AlertTaskCheckResultSchema>;

export const AlertTaskBusinessPhaseSchema = z.enum([
  "evidence",
  "publish_readback",
  "review",
  "business_writeback",
  "notification",
  "final_verification",
]);
export const AlertTaskBusinessProgressSchema = z.object({
  taskId: z.string(),
  taskExecutionState: z.string().max(64),
  agentExecutionState: z.enum(["unknown", "completed"]),
  phases: z
    .array(
      z.object({
        phase: AlertTaskBusinessPhaseSchema,
        status: z.enum(["unknown", "pending", "running", "succeeded", "failed"]),
        reason: z.enum([
          "original_binding_unknown",
          "artifact_missing_or_invalid",
          "recorded_evidence_verified",
          "recorded_readback_verified",
          "recorded_review_verified",
          "recorded_close_verified",
          "recorded_final_verified",
          "recorded_failure",
          "recorded_pending",
          "recorded_binding_mismatch",
          "readback_unverified",
          "review_binding_unverified",
          "prerequisites_unverified",
        ]),
        evidence: z.array(
          z.union([
            z.object({ label: z.literal("published_document"), url: z.string().max(2048) }),
            z.object({
              label: z.enum([
                "investigation_result",
                "review_receipt",
                "close_receipt",
                "final_report",
              ]),
              workspaceId: z.string().min(1).max(256),
              relativePath: z.string().min(1).max(4096),
            }),
          ]),
        ),
      }),
    )
    .length(6),
  blocker: AlertTaskBusinessPhaseSchema.nullable(),
  nextAction: z.enum([
    "verify_original_binding",
    "verify_original_receipts",
    "none",
    "dispatch_required",
    "inspect_host_agent",
    "publish_required",
    "publication_required",
    "merge_published_result_required",
    "review_required",
    "business_rework_required",
    "result_ready_to_close",
    "close_repair_required",
    "notification_repair_required",
    "verify_single_alert_required",
    "final_drain_required",
    "scope_confirmation_required",
    "handoff_required",
  ]),
});
export type AlertTaskBusinessProgress = z.infer<typeof AlertTaskBusinessProgressSchema>;

export const AlertTaskAuthInspectionSchema = z.object({
  taskId: z.string(),
  original: AlertTaskAuthBindingSchema,
  current: AlertTaskAuthBindingSchema,
  originalResources: AlertTaskOriginalResourcesSchema.optional(),
  effectiveCredentialRevision: z.string().max(128).nullable(),
  hostPersonalOAuth: z.object({
    status: z.enum(["unknown", "authorized", "unauthorized"]),
    source: z.literal("host_personal_oauth"),
  }),
  mismatches: z.array(
    z.enum([
      "appId",
      "botId",
      "botSource",
      "credentialId",
      "channel",
      "bytedcliProfile",
      "larkCliProfile",
      "actorOpenId",
    ]),
  ),
  identity: AlertTaskCheckResultSchema,
  resource: AlertTaskCheckResultSchema,
  scope: AlertTaskCheckResultSchema,
  network: AlertTaskCheckResultSchema,
  checkedAt: z.string().nullable(),
  attempted: AlertTaskAuthBindingSchema.optional(),
  actual: AlertTaskAuthBindingSchema.optional(),
  businessProgress: AlertTaskBusinessProgressSchema.optional(),
});
export type AlertTaskAuthInspection = z.infer<typeof AlertTaskAuthInspectionSchema>;

export const AlertTroubleshooterTaskInspectRequestSchema = z.object({
  type: z.literal("plugin.alert_troubleshooter.task.inspect.request"),
  requestId: z.string(),
  pluginId: z.string().min(1),
  appId: z.string().min(1),
  projectId: z.string().min(1),
  taskId: z.string().min(1),
  validateResource: z.boolean().optional(),
});
export const AlertTroubleshooterTaskInspectResponseSchema = z.object({
  type: z.literal("plugin.alert_troubleshooter.task.inspect.response"),
  payload: z.object({
    requestId: z.string(),
    inspection: AlertTaskAuthInspectionSchema.nullable(),
    error: z.string().nullable(),
  }),
});
