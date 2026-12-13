import { z } from "zod";
import {
  InboxContextSchema,
  InboxSettlementSchema,
  InboxSourceTriageSchema,
} from "./personal-inbox.js";

const id = z.string().min(1).max(256);
/** A connector's deterministic triage decision; generic ingest consumes `sourceTriage` when no model/rule decides. */
export const ConnectorSourceTriageSchema = InboxSourceTriageSchema;
/** A connector's explicit source settlement (merged/closed/read/withdrawn) that settles the inbox item. */
export const ConnectorSettlementSchema = InboxSettlementSchema;
export const ConnectorIdentitySchema = InboxContextSchema.extend({ connectorId: id });
export const ConnectorCapabilitySchema = z.enum([
  "read",
  "search",
  "actions",
  "archive",
  "history",
  "threads",
  "files",
  "settle",
]);
export const ConnectorCapabilitiesSchema = z.array(ConnectorCapabilitySchema).max(8);
export const ConnectorCallSchema = ConnectorIdentitySchema.extend({
  operation: ConnectorCapabilitySchema.exclude(["read"]),
  args: z.record(z.string(), z.json()),
  operationId: id.optional(),
});
export const ConnectorCallResultSchema = z.json();
export type ConnectorCapability = z.infer<typeof ConnectorCapabilitySchema>;
export type ConnectorCall = z.infer<typeof ConnectorCallSchema>;
export const ChannelCapabilitiesSchema = z.object({
  threads: z.boolean(),
  filesIn: z.boolean(),
  filesOut: z.boolean(),
  approvals: z.enum(["none", "text", "buttons"]),
  replyOnly: z.boolean(),
  maxText: z.number().int().min(1).max(80000),
});
export const ChannelMessageSchema = z.object({
  id,
  chatId: id,
  threadId: id.optional(),
  replyTo: id.optional(),
  text: z.string().max(80000),
  files: z
    .array(z.object({ ref: id, name: id, mediaType: id, size: z.number().int().nonnegative() }))
    .max(4)
    .optional(),
});
export const ConfiguredSourceSchema = ConnectorIdentitySchema.extend({
  kind: z.enum(["mail", "github", "lark", "wecom", "imessage"]),
  account: id,
  credentialRef: id.optional(),
  settings: z.record(z.string(), z.json()),
  enabled: z.boolean(),
  revision: z.number().int().positive().optional(),
});
export const BrowserDraftSchema = z.object({
  id,
  url: z.url().max(2048),
  title: z.string().max(1000),
  quote: z.string().max(16000),
  note: z.string().max(16000),
  createdAt: z.number().int().nonnegative(),
  annotation: z
    .object({
      selector: z.string().max(2048),
      text: z.string().max(8000),
      rect: z.object({
        x: z.number(),
        y: z.number(),
        width: z.number().nonnegative(),
        height: z.number().nonnegative(),
      }),
    })
    .optional(),
  annotations: z
    .array(
      z.object({
        selector: z.string().max(2048),
        text: z.string().max(8000),
        rect: z.object({
          x: z.number(),
          y: z.number(),
          width: z.number().nonnegative(),
          height: z.number().nonnegative(),
        }),
      }),
    )
    .max(16)
    .optional(),
  screenshot: z
    .object({ mediaType: z.enum(["image/png", "image/jpeg"]), data: z.string().max(1400000) })
    .optional(),
});
export const BrowserBatchSchema = z.object({
  batchId: id,
  drafts: z.array(BrowserDraftSchema).min(1).max(20),
});
export const BrowserReceiptSchema = z.object({
  batchId: id,
  status: z.literal("committed"),
  draftIds: z.array(id).min(1).max(20),
  committedAt: z.number().int().nonnegative(),
});
export const BrowserPairingStartSchema = z.object({ name: z.string().min(1).max(80) }).strict();
export const BrowserPairingProofSchema = z
  .object({ id, secret: z.string().min(1).max(8192) })
  .strict();
export const BrowserPairingConfirmSchema = BrowserPairingProofSchema.extend({
  number: z.string().regex(/^\d{6}$/),
});
export const BrowserPairingChallengeSchema = z.object({
  id,
  secret: z.string().min(1).max(8192),
  expiresAt: z.number().int().positive(),
  authorizationUrl: z.url().max(2048),
  qr: z
    .object({
      rows: z
        .array(
          z
            .string()
            .regex(/^[01]+$/)
            .max(177),
        )
        .min(1)
        .max(177),
    })
    .refine((qr) => qr.rows.every((row) => row.length === qr.rows.length), "Invalid QR matrix"),
});
export const BrowserPairingResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("approved"), token: z.string().min(1).max(8192) }),
  z.object({ state: z.enum(["pending", "scanned", "confirm", "denied", "voided", "expired"]) }),
]);
export const ConnectorSyncSchema = ConnectorIdentitySchema.extend({
  maxPages: z.number().int().min(1).max(100).optional(),
});
export const MailSourceSettingsSchema = z
  .object({ mailboxes: z.array(z.string().min(1).max(128)).min(1).max(8) })
  .strict();
export const GitHubSourceSettingsSchema = z.object({ baseUrl: z.url().optional() }).strict();
export const IMessageSourceSettingsSchema = z
  .object({
    databasePath: z.string().min(1).optional(),
    sqliteBinary: z.string().min(1).optional(),
    machine: id.optional(),
  })
  .refine(
    (value) => Boolean(value.databasePath) !== Boolean(value.machine),
    "Choose local databasePath or authorized remote machine",
  )
  .strict();
export const MailSendApprovalSchema = z
  .object({
    approvalId: id,
    summary: z.string().min(1).max(2000),
    decidedBy: z.enum(["user", "model"]),
    decidedAt: z.number().int().nonnegative(),
  })
  .strict();
export type MailSendApproval = z.infer<typeof MailSendApprovalSchema>;
export const MailComposeDraftSchema = z
  .object({
    from: z.email(),
    to: z.array(z.email()).min(1).max(50),
    subject: z
      .string()
      .max(1000)
      .refine((value) => !/[\r\n]/.test(value)),
    text: z.string().max(80000),
    html: z.string().max(80000).optional(),
    inReplyTo: z
      .string()
      .max(1000)
      .refine((value) => !/[\r\n]/.test(value))
      .optional(),
    attachments: z
      .array(
        z.object({
          filename: z.string().max(256),
          contentType: z.string().max(128),
          contentBase64: z
            .string()
            .max(1400000)
            .regex(/^[A-Za-z0-9+/]*={0,2}$/),
        }),
      )
      .max(4)
      .optional(),
  })
  .strict();
export type MailComposeDraft = z.infer<typeof MailComposeDraftSchema>;
export const MailSendRequestSchema = ConnectorIdentitySchema.extend({
  operationId: id,
  from: z.email(),
  to: z.array(z.email()).min(1).max(50),
  subject: z
    .string()
    .max(1000)
    .refine((value) => !/[\r\n]/.test(value)),
  text: z.string().max(80000),
  html: z.string().max(80000).optional(),
  inReplyTo: z
    .string()
    .max(1000)
    .refine((value) => !/[\r\n]/.test(value))
    .optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string().max(256),
        contentType: z.string().max(128),
        contentBase64: z
          .string()
          .max(1400000)
          .regex(/^[A-Za-z0-9+/]*={0,2}$/),
      }),
    )
    .max(4)
    .optional(),
  approval: MailSendApprovalSchema.optional(),
});
export const MailSendReceiptSchema = z.object({
  operationId: id,
  messageId: z.string(),
  status: z.enum(["claimed", "unknown", "rejected", "accepted", "sent"]),
  sentCopy: z.enum(["pending", "claimed", "unknown", "appended", "provider_managed", "failed"]),
  accepted: z.array(z.string()).optional(),
  rejected: z.array(z.string()).optional(),
  error: z.string().optional(),
});
export const ConnectorSyncResultSchema = z.object({
  pages: z.number().int().nonnegative(),
  ingested: z.number().int().nonnegative(),
  replayed: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export const connectorRuntimeConfigRegistry = {
  configuredSource: ConfiguredSourceSchema,
  mail: MailSourceSettingsSchema,
  github: GitHubSourceSettingsSchema,
  imessage: IMessageSourceSettingsSchema,
};
export const connectorRuntimeApiRegistry = {
  "connector.sources.capabilities.request": ConnectorIdentitySchema,
  "connector.sources.capabilities.response": ConnectorCapabilitiesSchema,
  "connector.sources.call.request": ConnectorCallSchema,
  "connector.sources.call.response": ConnectorCallResultSchema,
  "connector.sources.configure.request": ConfiguredSourceSchema,
  "connector.sources.configure.response": ConfiguredSourceSchema,
  "connector.sources.revoke.request": ConnectorIdentitySchema,
  "connector.sources.list.request": InboxContextSchema,
  "connector.sources.list.response": z.array(ConfiguredSourceSchema),
  "connector.sources.sync.request": ConnectorSyncSchema,
  "connector.sources.sync.response": ConnectorSyncResultSchema,
  "connector.mail.send.request": MailSendRequestSchema,
  "connector.mail.send.response": MailSendReceiptSchema,
  "connector.browser.submit.request": BrowserBatchSchema,
  "connector.browser.submit.response": BrowserReceiptSchema,
};
export type ConfiguredSource = z.infer<typeof ConfiguredSourceSchema>;
export type ConnectorSourceTriage = z.infer<typeof ConnectorSourceTriageSchema>;
export type ConnectorSettlement = z.infer<typeof ConnectorSettlementSchema>;
export type BrowserDraft = z.infer<typeof BrowserDraftSchema>;
export type BrowserBatch = z.infer<typeof BrowserBatchSchema>;
export type BrowserReceipt = z.infer<typeof BrowserReceiptSchema>;
export type MailSendRequest = z.infer<typeof MailSendRequestSchema>;
export type MailSendReceipt = z.infer<typeof MailSendReceiptSchema>;
