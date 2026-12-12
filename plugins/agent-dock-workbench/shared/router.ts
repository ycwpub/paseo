import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
const id = z.string().min(1);
const json = z.record(z.string(), z.unknown());
export const sourceEnvelope = z
  .object({
    specVersion: z.literal("agentdock.source.v1"),
    sourceId: id,
    eventId: id,
    eventType: id,
    dedupeKey: id,
    occurredAt: z.string().datetime(),
    object: z.object({
      type: id,
      id,
      title: z.string().optional(),
      url: z.string().optional(),
    }),
    actor: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
        isBot: z.boolean().optional(),
      })
      .optional(),
    correlationKey: id.optional(),
    payload: json.default({}),
    raw: z.string().optional(),
    causationId: z.string().nullable().optional(),
    traceId: id,
  })
  .strict();
export const routerDecision = z
  .object({
    decision: z.enum(["ignore", "notify", "append", "create", "reopen", "escalate"]),
    caseId: id.optional(),
    session: z
      .object({
        mode: z.enum(["reuse", "create"]),
        sessionId: id.optional(),
        agentId: id.optional(),
        workspace: id.optional(),
        model: id.optional(),
        reasoningEffort: id.optional(),
      })
      .strict()
      .optional(),
    task: z
      .object({
        prompt: id,
        mode: z.enum(["queue", "interrupt"]).default("queue"),
      })
      .strict()
      .optional(),
    watch: z
      .object({
        on: z.array(id).default([]),
        until: z.string().datetime().optional(),
        timeoutMinutes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    reply: z.object({ action: id, target: id, body: z.string().optional() }).strict().optional(),
    reason: id,
    confidence: z.number().min(0).max(1),
    decisionSource: z.enum(["rule", "router", "fallback"]).optional(),
    throttled: z.boolean().optional(),
  })
  .strict();
export const sourceConfig = z
  .object({
    correlation: z
      .object({
        mode: z.enum(["object", "template", "per_event"]),
        template: z.string().optional(),
        reopen: z.boolean().optional(),
      })
      .default({ mode: "object" }),
    allowedRepos: z.array(id).default([]),
    allowedEvents: z.array(id).default([]),
    actions: z.array(id).default([]),
    actionBaseUrl: z.string().url().optional(),
    dryRun: z.boolean().default(true),
    cooldownMs: z.number().int().nonnegative().default(1000),
    maxNewCasesPerHour: z.number().int().positive().default(30),
    modelMode: z.boolean().default(false),
    confidenceThreshold: z.number().min(0).max(1).default(0.75),
    provider: id.default("codex"),
    cwd: id.default("/tmp"),
    heartbeatTimeoutMs: z.number().int().positive().default(120000),
  })
  .passthrough();
export const sourceSecrets = z
  .object({
    signingSecret: z.string().optional(),
    githubWebhookSecret: z.string().optional(),
    actionToken: z.string().optional(),
  })
  .strict();
export const sourceRecord = z.object({
  id,
  name: id,
  kind: z.enum(["webhook", "poll", "stream", "worker"]),
  enabled: z.boolean(),
  config: sourceConfig,
  secretRefs: z.array(id),
  secrets: sourceSecrets,
  routerSessionId: z.string().optional(),
  status: z.enum(["created", "running", "degraded", "failed", "stopped"]),
  lastSeenAt: z.string().optional(),
  lastEventAt: z.string().optional(),
  lastError: z.string().optional(),
  checkpoint: z.string().optional(),
  traceId: id,
  createdAt: id,
  updatedAt: id,
});
export const publicSource = sourceRecord
  .omit({ secrets: true })
  .extend({ hasSigningSecret: z.boolean(), hasActionToken: z.boolean() });
export const saveSourceInput = z.object({
  id: id.optional(),
  name: id,
  kind: z.enum(["webhook", "poll", "stream", "worker"]),
  enabled: z.boolean().optional(),
  config: sourceConfig,
  secretRefs: z.array(id).optional(),
  secrets: sourceSecrets.optional(),
});
export const caseRecord = z.object({
  id,
  sourceId: id,
  correlationKey: id,
  title: z.string(),
  status: z.enum(["open", "waiting", "closed"]),
  primarySessionId: z.string().optional(),
  routerSessionId: z.string().optional(),
  summary: z.string(),
  object: sourceEnvelope.shape.object,
  createdAt: id,
  updatedAt: id,
  closedAt: z.string().optional(),
  closeReason: z.string().optional(),
});
export const eventRecord = z.object({
  id,
  sourceId: id,
  envelope: sourceEnvelope,
  correlationKey: z.string().optional(),
  caseId: z.string().optional(),
  receivedAt: id,
  status: z.enum(["accepted", "processing", "processed", "ignored", "dead"]),
  decision: routerDecision.optional(),
  error: z.string().optional(),
  attempts: z.number().int().nonnegative(),
  availableAt: z.number(),
  processingAt: z.number().optional(),
});
export const watchRecord = z.object({
  id,
  caseId: id,
  sourceId: id,
  on: z.array(id),
  expiresAt: z.string().optional(),
  status: z.enum(["active", "fired", "cancelled", "expired"]),
  createdAt: id,
  firedAt: z.string().optional(),
});
export const actionRecord = z.object({
  id,
  sourceId: id,
  caseId: id.optional(),
  actionType: id,
  target: id,
  body: z.string(),
  idempotencyKey: id,
  confirmationDigest: id,
  confirmedAt: z.string().optional(),
  status: z.enum([
    "awaiting_confirmation",
    "pending",
    "running",
    "succeeded",
    "failed",
    "dead",
    "throttled",
    "uncertain",
  ]),
  attempts: z.number().int().nonnegative(),
  availableAt: z.number(),
  lastError: z.string().optional(),
  createdAt: id,
  updatedAt: id,
});
export const inboxRecord = z.object({
  id,
  caseId: id.optional(),
  kind: id,
  dedupeKey: id,
  payload: json,
  status: z.enum(["pending", "dispatched", "done"]),
  availableAt: z.number(),
  createdAt: id,
  dispatchedAt: z.string().optional(),
  lastError: z.string().optional(),
});
export const auditRecord = z.object({
  seq: z.number().int(),
  kind: id,
  actor: z.string(),
  summary: z.string(),
  caseId: z.string().optional(),
  createdAt: id,
});
export const routerState = z.object({
  revision: z.number().int(),
  paused: z.boolean(),
  routerSessionId: z.string().optional(),
  sources: z.array(sourceRecord),
  events: z.array(eventRecord),
  cases: z.array(caseRecord),
  watches: z.array(watchRecord),
  actions: z.array(actionRecord),
  inbox: z.array(inboxRecord),
  audits: z.array(auditRecord),
});
export const routerSnapshot = routerState.omit({ sources: true }).extend({
  sources: z.array(publicSource),
  diagnostics: z.object({
    pendingEvents: z.number(),
    pendingInbox: z.number(),
    oldestInboxAgeMs: z.number(),
    awaitingConfirmation: z.number(),
    uncertainActions: z.number(),
  }),
});
export const actionInput = actionRecord.pick({
  sourceId: true,
  caseId: true,
  actionType: true,
  target: true,
  body: true,
  idempotencyKey: true,
});
export const ingressInput = z.object({
  sourceId: id,
  body: z.string(),
  headers: z.record(z.string(), z.union([z.string(), z.array(z.string()), z.undefined()])),
  github: z.boolean().optional(),
});
export const ingressResult = z.object({
  accepted: z.boolean(),
  duplicate: z.boolean(),
  eventId: id,
  caseId: z.string().optional(),
  decision: routerDecision.optional(),
});
export const routerCommand = z.discriminatedUnion("op", [
  z.object({ op: z.literal("source.save"), source: saveSourceInput }),
  z.object({
    op: z.literal("source.enabled"),
    sourceId: id,
    enabled: z.boolean(),
  }),
  z.object({
    op: z.literal("source.heartbeat"),
    sourceId: id,
    checkpoint: z.string().optional(),
    error: z.string().optional(),
  }),
  z.object({ op: z.literal("router.pause"), paused: z.boolean() }),
  z.object({ op: z.literal("router.open") }),
  z.object({ op: z.literal("router.tick") }),
  z.object({ op: z.literal("case.close"), caseId: id, reason: id }),
  z.object({ op: z.literal("case.reopen"), caseId: id }),
  z.object({ op: z.literal("action.queue"), action: actionInput }),
  z.object({ op: z.literal("action.confirm"), actionId: id, digest: id }),
  z.object({ op: z.literal("action.retry"), actionId: id, digest: id }),
  z.object({ op: z.literal("event.retry"), eventId: id }),
]);
export const routerGet = defineRpc({
  name: "router.get",
  input: z.object({}),
  output: routerSnapshot,
});
export const routerMutate = defineRpc({
  name: "router.mutate",
  input: routerCommand,
  output: routerSnapshot,
});
export const routerIngress = defineRpc({
  name: "router.ingress",
  input: ingressInput,
  output: ingressResult,
});
export const routerDryRun = defineRpc({
  name: "router.dry-run",
  input: ingressInput,
  output: z.object({
    envelope: sourceEnvelope,
    correlationKey: z.string().optional(),
    decision: routerDecision,
  }),
});
export const routerHttpIngress = defineRpc({
  name: "router.http-ingress",
  input: ingressInput,
  output: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      statusCode: z.union([z.literal(200), z.literal(202)]),
      result: ingressResult,
    }),
    z.object({
      ok: z.literal(false),
      statusCode: z.number().int().min(400).max(599),
      error: z.object({ code: id, message: z.string() }),
    }),
  ]),
});
export const routerHttpDryRun = defineRpc({
  name: "router.http-dry-run",
  input: ingressInput,
  output: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      statusCode: z.literal(200),
      result: routerDryRun.output,
    }),
    z.object({
      ok: z.literal(false),
      statusCode: z.number().int().min(400).max(599),
      error: z.object({ code: id, message: z.string() }),
    }),
  ]),
});
export const routerWatch = defineSubscription({
  name: "router.watch",
  input: z.object({ afterRevision: z.number().int().nonnegative().default(0) }),
  event: routerSnapshot,
});
export type Source = z.infer<typeof sourceRecord>;
export type Envelope = z.infer<typeof sourceEnvelope>;
export type RouterDecision = z.infer<typeof routerDecision>;
export type RouterState = z.infer<typeof routerState>;
export type RouterCommand = z.input<typeof routerCommand>;
export type RouterSnapshot = z.infer<typeof routerSnapshot>;
