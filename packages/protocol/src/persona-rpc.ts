import { z } from "zod";
import {
  MeshIdSchema,
  MeshForwardFrameSchema,
  MeshResumeFrameSchema,
  MeshMutationSchema,
  MeshHistoryQuerySchema,
  MeshReservationRequestSchema,
} from "./execution-mesh.js";
import {
  DeviceToolCallSchema,
  DeviceToolClaimSchema,
  DeviceRegistrationSchema,
  DeviceToolIdSchema,
  isDeviceToolWrite,
} from "./device-tools.js";

const nativeText = z.string().min(1).max(2000);
export const PersonaMeshPayloadSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reserve"),
    request: MeshReservationRequestSchema.omit({ principal: true }),
  }),
  z.strictObject({
    kind: z.literal("history"),
    leaseId: z.string().min(1).max(128),
    fence: z.number().int().positive(),
    sessionId: z.string().min(1).max(128),
    query: MeshHistoryQuerySchema,
  }),
  z.strictObject({
    kind: z.literal("mutate"),
    leaseId: z.string().min(1).max(128),
    fence: z.number().int().positive(),
    command: MeshMutationSchema.omit({ principal: true }),
  }),
]);
export const PersonaMeshResumeSchema = MeshResumeFrameSchema;
export const PersonaMeshForwardSchema = z.strictObject({
  sessionId: MeshResumeFrameSchema.shape.sessionId,
  frame: MeshForwardFrameSchema.extend({ payload: PersonaMeshPayloadSchema }),
});
export const PersonaMeshElectionSchema = z.strictObject({
  group: MeshIdSchema,
  center: MeshIdSchema,
  term: z.number().int().positive(),
});
export const PersonaMeshPeerSchema = z.strictObject({
  group: MeshIdSchema,
  peer: MeshIdSchema,
  pin: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  ttlMs: z.number().int().min(100).max(300000),
});
export const PersonaMeshPathSchema = z.strictObject({
  id: MeshIdSchema,
  nodeId: MeshIdSchema,
  pin: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  kind: z.enum(["direct", "tunnel", "relay"]),
  rttMs: z.number().min(0).max(120000),
  queuedBytes: z.number().int().min(0).max(1e9),
  ready: z.boolean(),
  cooldownUntil: z.number().int().nonnegative(),
});
const nativeEmpty = z.strictObject({});
const nativeTypes = z.array(nativeText).min(1).max(20);
const nativeRange = { start: z.number().int().nonnegative(), end: z.number().int().nonnegative() };
const nativePage = {
  limit: z.number().int().min(1).max(200).optional(),
  anchor: z.string().min(1).max(64000).optional(),
};
const nativePoint = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  name: nativeText.optional(),
  mode: z.enum(["driving", "walking", "transit"]).optional(),
};
const nativeCall = <N extends string, S extends z.ZodType>(tool: N, args: S) =>
  z.strictObject({ tool: z.literal(tool), args });
export const NativeHostCallSchema = z.union([
  DeviceToolCallSchema,
  z.discriminatedUnion("tool", [
    nativeCall(
      "health.types",
      z.strictObject({
        kind: z.enum(["quantity", "category", "workout", "activity_summary"]).optional(),
      }),
    ),
    nativeCall("health.request_access", z.strictObject({ types: nativeTypes })),
    nativeCall(
      "health.samples",
      z.strictObject({
        type: nativeText,
        ...nativeRange,
        ...nativePage,
        unit: nativeText.optional(),
      }),
    ),
    nativeCall("health.sources", z.strictObject({ type: nativeText, ...nativeRange })),
    nativeCall(
      "health.summary",
      z.strictObject({
        metrics: nativeTypes.optional(),
        days: z.number().int().min(1).max(90).optional(),
      }),
    ),
    nativeCall("health.workouts", z.strictObject({ ...nativeRange, ...nativePage })),
    nativeCall("health.workout_detail", z.strictObject({ id: nativeText, ...nativeRange })),
    nativeCall(
      "health.write_sample",
      z
        .strictObject({
          metric: z.enum(["steps", "distance", "active_energy", "weight", "sleep"]),
          value: z.number().finite().nonnegative().optional(),
          start: nativeRange.start,
          end: nativeRange.end.optional(),
        })
        .refine(
          (v) =>
            v.metric === "sleep"
              ? v.value === undefined && v.end !== undefined && v.end > v.start
              : v.value !== undefined,
          "Sleep requires a time interval; quantity samples require a value",
        ),
    ),
    nativeCall("health.watch", z.strictObject({ types: nativeTypes })),
    nativeCall("health.unwatch", z.strictObject({ types: nativeTypes })),
    nativeCall("screen.tree", nativeEmpty),
    nativeCall("screen.screenshot", nativeEmpty),
    nativeCall(
      "screen.tap",
      z.strictObject({
        x: z.number().finite(),
        y: z.number().finite(),
        toX: z.number().finite().optional(),
        toY: z.number().finite().optional(),
        durationMs: z.number().int().positive().max(60000).optional(),
      }),
    ),
    nativeCall("screen.text", z.strictObject({ text: z.string().min(1).max(64000) })),
    nativeCall(
      "screen.global_action",
      z.strictObject({ action: z.enum(["back", "home", "recents", "notifications"]) }),
    ),
    nativeCall(
      "notifications.read_retained",
      z.strictObject({ limit: z.number().int().min(1).max(200).optional() }),
    ),
    nativeCall("location.request_always", nativeEmpty),
    nativeCall("location.background.start", nativeEmpty),
    nativeCall("location.background.stop", nativeEmpty),
    nativeCall("location.background.status", nativeEmpty),
    nativeCall("location.current_background", nativeEmpty),
    nativeCall(
      "maps.search",
      z
        .strictObject({
          query: z.string().min(1).max(1000),
          latitude: nativePoint.latitude.optional(),
          longitude: nativePoint.longitude.optional(),
          radius_meters: z.number().int().min(100).max(50000).optional(),
          limit: z.number().int().min(1).max(20).optional(),
        })
        .refine(
          (v) => (v.latitude === undefined) === (v.longitude === undefined),
          "Search center requires both coordinates",
        ),
    ),
    nativeCall("maps.navigate", z.strictObject(nativePoint)),
    nativeCall(
      "maps.route",
      z.strictObject({
        ...nativePoint,
        from_latitude: nativePoint.latitude.optional(),
        from_longitude: nativePoint.longitude.optional(),
      }),
    ),
    nativeCall("alarms.list", nativeEmpty),
    nativeCall(
      "alarms.create",
      z.strictObject({
        time: z.string().min(1).max(100),
        repeat: z
          .array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]))
          .max(7)
          .optional(),
        label: nativeText.optional(),
      }),
    ),
    nativeCall(
      "alarms.timer",
      z.strictObject({
        seconds: z.number().int().positive().max(86400),
        label: nativeText.optional(),
      }),
    ),
    nativeCall("alarms.cancel", z.strictObject({ id: DeviceToolIdSchema })),
    nativeCall("alarms.pause", z.strictObject({ id: DeviceToolIdSchema })),
    nativeCall("alarms.resume", z.strictObject({ id: DeviceToolIdSchema })),
    nativeCall("shortcuts.list", nativeEmpty),
    nativeCall(
      "shortcuts.allow",
      z.strictObject({ name: z.string().min(1).max(500), purpose: nativeText.optional() }),
    ),
    nativeCall("shortcuts.forget", z.strictObject({ name: nativeText })),
    nativeCall(
      "shortcuts.run",
      z.strictObject({
        name: z.string().min(1).max(500),
        input: z.string().min(1).max(64000).optional(),
      }),
    ),
  ]),
]);
export type NativeHostCall = z.infer<typeof NativeHostCallSchema>;
export type NativeHostTool = NativeHostCall["tool"];
export const NativeHostToolSchema = z
  .string()
  .refine(
    (v) =>
      v !== "system.shortcut" &&
      (DeviceToolCallSchema.options.some((s) => s.shape.tool.value === v) ||
        NativeHostCallSchema.options[1].options.some((s) => s.shape.tool.value === v)),
  )
  .transform((v) => v as NativeHostTool);
const nativeReads = new Set<string>([
  "health.types",
  "health.samples",
  "health.sources",
  "health.summary",
  "health.workouts",
  "health.workout_detail",
  "location.background.status",
  "location.current_background",
  "maps.search",
  "alarms.list",
  "shortcuts.list",
  "screen.tree",
  "screen.screenshot",
  "notifications.read_retained",
]);
export function nativeHostWrites(tool: NativeHostTool): boolean {
  return DeviceToolCallSchema.options.some((s) => s.shape.tool.value === tool)
    ? isDeviceToolWrite(tool as Parameters<typeof isDeviceToolWrite>[0])
    : !nativeReads.has(tool);
}
export const NativeHostClaimSchema = z
  .strictObject({ ...DeviceToolClaimSchema.shape, call: NativeHostCallSchema })
  .refine(
    (v) => v.confirmed === nativeHostWrites(v.call.tool),
    "Native writes require foreground confirmation",
  );
export type NativeHostClaim = z.infer<typeof NativeHostClaimSchema>;
export const NativeHostRegistrationSchema = DeviceRegistrationSchema.extend({
  capabilities: z
    .array(NativeHostToolSchema)
    .max(100)
    .refine((v) => new Set(v).size === v.length),
  healthOptIn: z.boolean().default(false),
});
export const NativePairSchema = z.strictObject({
  pairId: DeviceToolIdSchema,
  nonce: z.string().min(32).max(128),
});
export const NativeEnrollmentSchema = z.strictObject({
  name: nativeText,
  platform: DeviceRegistrationSchema.shape.platform,
  role: z.literal("device"),
});
export const NativePairApprovalSchema = NativePairSchema.extend({
  role: z.literal("device"),
  allow: z.boolean(),
});
export const NativeCallRegistrationSchema = z.strictObject({
  ringing: z.boolean(),
  voice: z.boolean(),
  notifications: z.boolean(),
});
export const NativeCallResponseSchema = z.strictObject({
  signalId: z.string().min(1).max(128),
  eventId: z.string().min(1).max(128),
  event: z.enum([
    "ringing",
    "answered",
    "declined",
    "ring_timeout",
    "voice.ready",
    "ended",
    "notification.delivered",
    "signal.ack",
  ]),
});
export const NativeCallSignalSchema = z.strictObject({
  id: z.string(),
  callId: z.string(),
  conversationId: z.string(),
  attempt: z.number().int().nonnegative(),
  kind: z.enum([
    "ring",
    "ring.stop",
    "voice.start",
    "voice.stop",
    "notification",
    "notification.withdraw",
  ]),
  title: z.string(),
  mode: z.literal("call"),
  expiresAt: z.number().int().nonnegative(),
});

export const PERSONA_OPERATIONS = {
  "native-host": {
    query: ["capabilities", "pairs", "devices", "get", "result", "calls.signals"],
    mutate: [
      "enroll",
      "approve",
      "redeem",
      "register",
      "connect",
      "disconnect",
      "claim",
      "receipt",
      "nextConfirmation",
      "confirm",
      "enqueue",
      "cancel",
      "revoke",
      "setCapabilities",
      "calls.register",
      "calls.respond",
    ],
  },
  "personal-tasks": {
    query: [
      "capabilities",
      "getTodo",
      "listTodos",
      "getPlan",
      "listPlans",
      "getRun",
      "listRuns",
      "listReviews",
      "listEvents",
      "supervise",
    ],
    mutate: [
      "createTodo",
      "updateTodo",
      "completeTodo",
      "reopenTodo",
      "transitionTodo",
      "setDependencies",
      "createPlan",
      "editPlan",
      "publishPlan",
      "launch",
      "launchPlan",
      "recover",
      "review",
      "rework",
      "park",
      "takeover",
      "cancel",
      "claimReminders",
    ],
  },
  inbox: {
    query: [
      "capabilities",
      "list",
      "listPage",
      "get",
      "history",
      "historyPage",
      "getVersion",
      "journal",
      "getSettings",
      "folders",
      "getOperation",
      "getTodoLink",
      "todoSources",
      "retriage",
      "getFollowup",
      "followups",
    ],
    mutate: [
      "configureRules",
      "createFolder",
      "updateItemWithReceipt",
      "saveDraftWithReceipt",
      "batchDone",
      "undo",
      "merge",
      "unmerge",
      "convertToTodo",
      "reply",
      "forward",
      "reconcileDelivery",
      "followup",
      "reconcileFollowup",
    ],
  },
  "knowledge-archive": {
    query: [
      "capabilities",
      "getSource",
      "listSources",
      "listRecords",
      "readRecord",
      "readAttachment",
      "listEntities",
      "listKnowledge",
      "search",
      "getLearning",
      "listLearning",
      "learningAudit",
    ],
    mutate: [
      "registerSource",
      "setSourceEnabled",
      "forgetSource",
      "correctRecord",
      "rebuildSearchIndex",
      "proposeLearning",
      "decideLearning",
    ],
  },
  domains: {
    query: [
      "capabilities",
      "export",
      "directions.get",
      "directions.list",
      "directions.getGoal",
      "directions.goals",
      "directions.tree",
      "directions.events",
      "books.get",
      "books.list",
      "books.getFact",
      "books.facts",
      "books.renderFacts",
      "books.getRule",
      "books.rules",
      "books.ruleHistory",
      "books.renderRules",
      "books.reviewDue",
      "tones.get",
      "tones.list",
      "tones.bindings",
      "tones.resolve",
      "pages.get",
      "pages.list",
      "pages.history",
      "pages.readings",
      "pages.alerts",
      "health.grants",
      "health.getIntake",
      "health.listIntakes",
      "health.getWorkout",
      "health.listWorkouts",
      "health.getProfile",
      "health.summary",
      "health.notifications",
      "health.tombstones",
      "authority.validate",
      "authority.aggregate",
      "context",
      "watch",
    ],
    mutate: [
      "directions.create",
      "directions.update",
      "directions.remove",
      "directions.succeed",
      "directions.createGoal",
      "directions.updateGoal",
      "directions.removeGoal",
      "books.create",
      "books.update",
      "books.remove",
      "books.writeFact",
      "books.withdrawFact",
      "books.writeRule",
      "books.updateRule",
      "books.removeRule",
      "tones.create",
      "tones.update",
      "tones.remove",
      "tones.bind",
      "tones.unbind",
      "pages.create",
      "pages.keep",
      "pages.patch",
      "pages.restore",
      "pages.pause",
      "pages.bindRoutine",
      "pages.writeReading",
      "pages.remove",
      "health.authorize",
      "health.revoke",
      "health.createIntake",
      "health.updateIntake",
      "health.removeIntake",
      "health.createWorkout",
      "health.updateWorkout",
      "health.removeWorkout",
      "health.createProfile",
      "health.updateProfile",
      "health.removeProfile",
      "authority.takeover",
      "runRoutine",
    ],
  },
  "device-tools": {
    query: ["capabilities", "devices", "get", "result"],
    mutate: [
      "setPrimary",
      "setCapabilities",
      "revoke",
      "cancel",
      "enqueue",
      "confirm",
      "revise",
      "nextConfirmation",
      "register",
      "connect",
      "disconnect",
      "claim",
      "receipt",
      "reconcile",
    ],
  },
  "connector-runtime": {
    query: [
      "capabilities",
      "list",
      "sourceCapabilities",
      "discover",
      "query",
      "search",
      "archive",
      "history",
      "threads",
      "files",
      "settle",
    ],
    mutate: ["configure", "revoke", "sync", "submit", "sendMail", "call", "actions"],
  },
  "personal-media": {
    query: [
      "capabilities",
      "recordings.get",
      "recordings.list",
      "recordings.segments",
      "recordings.read",
      "minutes.list",
      "sync",
      "health",
      "reviews.get",
      "reviews.list",
      "schedules.get",
      "schedules.list",
      "rules.get",
      "rules.list",
      "calls.get",
      "calls.list",
      "calls.state",
      "subscriptions.get",
      "subscriptions.list",
      "subscriptions.items",
      "subscriptions.groups",
      "subscriptions.destination_health",
      "subscriptions.delivery_health",
    ],
    mutate: [
      "recordings.create",
      "recordings.sync_create",
      "recordings.update",
      "recordings.materials",
      "recordings.append",
      "recordings.control",
      "recordings.sync_control",
      "recordings.bookmark",
      "recordings.finalize",
      "recordings.edit_transcript",
      "recordings.transcribe",
      "recordings.delete",
      "minutes.save",
      "minutes.generate",
      "effects.reconcile",
      "reviews.day",
      "reviews.week",
      "reviews.update",
      "reviews.delete",
      "reviews.confirm_action",
      "reviews.voice",
      "reviews.schedule",
      "schedules.create",
      "schedules.delete",
      "rules.create",
      "rules.update",
      "rules.delete",
      "calls.create",
      "calls.bind",
      "calls.dispatch",
      "calls.event",
      "calls.reconcile",
      "calls.pickup",
      "calls.cancel",
      "calls.delete",
      "subscriptions.create",
      "subscriptions.update",
      "subscriptions.delete",
      "subscriptions.poll",
      "subscriptions.push",
      "subscriptions.item_state",
      "subscriptions.deliver",
      "subscriptions.recover_poll",
      "subscriptions.reconcile_deliveries",
    ],
  },
  "extension-compatibility": {
    query: [
      "capabilities",
      "installed",
      "importManifest",
      "validateView",
      "planInstallation",
      "prepareSdk",
      "listInstalled",
      "retainedVersions",
      "listCatalog",
    ],
    mutate: ["start", "call", "stop", "preview", "commit", "rollback", "previewPlan", "commitPlan"],
  },
  "execution-mesh": {
    query: [
      "capabilities",
      "nodes",
      "validateLease",
      "history",
      "nativeHistory",
      "connection.state",
      "group",
      "package.list",
    ],
    mutate: [
      "registerNode",
      "registerPool",
      "registerPath",
      "elect",
      "discover",
      "heartbeat",
      "revokeNode",
      "reserve",
      "renew",
      "release",
      "mutate",
      "password.start",
      "password.finish",
      "connection.open",
      "connection.lost",
      "connection.recover",
      "connection.forward",
      "connection.close",
      "host.resume",
      "host.reset",
      "host.forward",
    ],
  },
  "personal-experience": {
    query: [
      "capabilities",
      "info",
      "listCards",
      "listReviews",
      "getReview",
      "pendingPermissions",
      "listSubmissions",
      "reviewEvents",
      "getSettings",
      "avatars.list",
      "avatars.file",
      "actions.get",
      "shares.source",
      "shares.read",
    ],
    mutate: [
      "createCard",
      "setSettings",
      "ownerComment",
      "actions.register",
      "actions.deliver",
      "actions.cancel",
      "actions.recover",
      "shares.create",
      "shares.revoke",
      "respondToPermission",
      "updateCard",
      "submitCard",
      "createReview",
      "createInvite",
      "revokeReview",
      "revokeInvite",
      "resolveComment",
      "send",
    ],
  },
} as const;
export type PersonaModule = keyof typeof PERSONA_OPERATIONS;
export type PersonaLane = "query" | "mutate";
export type PersonaJson = z.infer<ReturnType<typeof z.json>>;

// Wire values already crossed JSON serialization. Recursive z.json() is miscompiled
// by zod-aot when nested inside a session message, as with JsonWireValueSchema.
const PersonaJsonWireSchema = z.unknown() as z.ZodType<PersonaJson>;
export function isPersonaOperation(
  module: string,
  lane: PersonaLane,
  operation: string,
): module is PersonaModule {
  return (
    Object.hasOwn(PERSONA_OPERATIONS, module) &&
    (PERSONA_OPERATIONS[module as PersonaModule][lane] as readonly string[]).includes(operation)
  );
}
export const PersonaRequestPayloadSchema = z.object({
  requestId: z.string().min(1).max(128),
  module: z.string().min(1).max(64),
  operation: z.string().min(1).max(128),
  input: PersonaJsonWireSchema.optional(),
});
export const PersonaResponsePayloadSchema = z.object({
  requestId: z.string().min(1).max(128),
  module: z.string().min(1).max(64),
  operation: z.string().min(1).max(128),
  result: PersonaJsonWireSchema.optional(),
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }).optional(),
});
export const PersonaQueryRequestSchema = z.object({
  type: z.literal("persona.query.request"),
  payload: PersonaRequestPayloadSchema,
});
export const PersonaMutateRequestSchema = z.object({
  type: z.literal("persona.mutate.request"),
  payload: PersonaRequestPayloadSchema,
});
export const PersonaQueryResponseSchema = z.object({
  type: z.literal("persona.query.response"),
  payload: PersonaResponsePayloadSchema,
});
export const PersonaMutateResponseSchema = z.object({
  type: z.literal("persona.mutate.response"),
  payload: PersonaResponsePayloadSchema,
});
export const PersonaInboundSchemas = [
  PersonaQueryRequestSchema,
  PersonaMutateRequestSchema,
] as const;
export const PersonaOutboundSchemas = [
  PersonaQueryResponseSchema,
  PersonaMutateResponseSchema,
] as const;
export type PersonaRequest =
  | z.infer<typeof PersonaQueryRequestSchema>
  | z.infer<typeof PersonaMutateRequestSchema>;
export type PersonaResponse =
  | z.infer<typeof PersonaQueryResponseSchema>
  | z.infer<typeof PersonaMutateResponseSchema>;
