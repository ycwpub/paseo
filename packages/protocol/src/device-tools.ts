import { z } from "zod";

export const DeviceToolIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_.:-]+$/);
export const DeviceToolTimeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const text = z.string().min(1).max(2000);
const note = z.string().max(20000);
const limit = z.number().int().min(1).max(200).optional();
const empty = z.strictObject({});
const contactFields = {
  givenName: text.optional(),
  familyName: text.optional(),
  company: text.optional(),
  phones: z
    .array(z.strictObject({ value: text, label: text.optional() }))
    .max(50)
    .optional(),
  emails: z
    .array(z.strictObject({ value: z.email(), label: text.optional() }))
    .max(50)
    .optional(),
};
const eventFields = {
  title: text.optional(),
  start: DeviceToolTimeSchema.optional(),
  end: DeviceToolTimeSchema.optional(),
  location: text.optional(),
  notes: note.optional(),
  allDay: z.boolean().optional(),
  calendarId: DeviceToolIdSchema.optional(),
};
const occurrence = {
  id: DeviceToolIdSchema,
  occurrenceStart: DeviceToolTimeSchema.optional(),
  span: z.enum(["this", "future"]).optional(),
};
const reminderFields = {
  title: text.optional(),
  due: DeviceToolTimeSchema.nullable().optional(),
  notes: note.nullable().optional(),
  listId: DeviceToolIdSchema.optional(),
  priority: z.number().int().min(0).max(9).optional(),
  location: z
    .strictObject({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      radiusMeters: z.number().positive().max(100000).optional(),
      trigger: z.enum(["arrive", "leave"]),
    })
    .nullable()
    .optional(),
};
function call<N extends string, S extends z.ZodType>(tool: N, args: S) {
  return z.strictObject({ tool: z.literal(tool), args });
}
function validRange(value: { start?: number; end?: number }) {
  return value.start === undefined || value.end === undefined || value.end > value.start;
}

/** No executable names or client-selected write flags. Native targets implement this catalog. */
export const DeviceToolCallSchema = z.discriminatedUnion("tool", [
  call("contacts.search", z.strictObject({ query: text, limit })),
  call(
    "contacts.create",
    z
      .strictObject(contactFields)
      .refine(
        (v) => Boolean(v.givenName || v.familyName || v.company),
        "A name or company is required",
      ),
  ),
  call(
    "contacts.update",
    z.strictObject({ id: DeviceToolIdSchema, ...contactFields, replace: z.boolean().optional() }),
  ),
  call(
    "calendar.list",
    z
      .strictObject({
        start: DeviceToolTimeSchema,
        end: DeviceToolTimeSchema,
        query: text.optional(),
        limit,
      })
      .refine(validRange, "Invalid range"),
  ),
  call(
    "calendar.create",
    z
      .strictObject({
        ...eventFields,
        title: text,
        start: DeviceToolTimeSchema,
        end: DeviceToolTimeSchema,
      })
      .refine(validRange, "Invalid range"),
  ),
  call(
    "calendar.update",
    z.strictObject({ ...occurrence, ...eventFields }).refine(validRange, "Invalid range"),
  ),
  call("calendar.delete", z.strictObject(occurrence)),
  call(
    "reminders.list",
    z.strictObject({
      listId: DeviceToolIdSchema.optional(),
      includeCompleted: z.boolean().optional(),
      limit,
    }),
  ),
  call("reminders.create", z.strictObject({ ...reminderFields, title: text })),
  call("reminders.update", z.strictObject({ id: DeviceToolIdSchema, ...reminderFields })),
  call("reminders.complete", z.strictObject({ id: DeviceToolIdSchema, completed: z.boolean() })),
  call("reminders.delete", z.strictObject({ id: DeviceToolIdSchema })),
  call(
    "health.query",
    z
      .strictObject({
        type: text,
        start: DeviceToolTimeSchema,
        end: DeviceToolTimeSchema,
        limit,
        anchor: text.optional(),
      })
      .refine(validRange, "Invalid range"),
  ),
  call(
    "health.write",
    z
      .strictObject({
        type: text,
        value: z.number().finite(),
        unit: text,
        start: DeviceToolTimeSchema,
        end: DeviceToolTimeSchema,
      })
      .refine((v) => v.end >= v.start, "Invalid range"),
  ),
  call("location.current", z.strictObject({ accuracy: z.enum(["balanced", "high"]).optional() })),
  call("photos.list", z.strictObject({ limit, after: text.optional() })),
  call(
    "photos.read",
    z.strictObject({
      id: DeviceToolIdSchema,
      maxPixels: z.number().int().min(1).max(16000000).optional(),
    }),
  ),
  call("clipboard.read", empty),
  call("clipboard.write", z.strictObject({ text: z.string().max(100000) })),
  call("notifications.list", z.strictObject({ limit })),
  call(
    "notifications.schedule",
    z.strictObject({ title: text, body: note, at: DeviceToolTimeSchema.optional() }),
  ),
  call("notifications.cancel", z.strictObject({ id: DeviceToolIdSchema })),
  call("system.info", empty),
  call(
    "system.open_url",
    z.strictObject({
      url: z.url().refine((url) => /^https?:\/\//i.test(url), "Only HTTP(S) URLs are supported"),
    }),
  ),
  call("system.call", z.strictObject({ number: z.string().regex(/^\+?[0-9 ()-]{3,40}$/) })),
  call("system.compose_message", z.strictObject({ to: text, body: note })),
  call("system.alarm", z.strictObject({ at: DeviceToolTimeSchema, label: text })),
  call(
    "system.home_control",
    z.strictObject({
      accessoryId: DeviceToolIdSchema,
      control: text,
      value: z.union([z.string(), z.number().finite(), z.boolean()]),
    }),
  ),
  call("system.shortcut", z.strictObject({ name: text, input: note.optional() })),
  call("system.media", z.strictObject({ action: z.enum(["play", "pause", "next", "previous"]) })),
]);
export type DeviceToolCall = z.infer<typeof DeviceToolCallSchema>;
export type DeviceToolName = DeviceToolCall["tool"];
export const DeviceToolNameSchema = z.enum(
  DeviceToolCallSchema.options.map((s) => s.shape.tool.value),
);
const readTools = new Set<DeviceToolName>([
  "contacts.search",
  "calendar.list",
  "reminders.list",
  "health.query",
  "location.current",
  "photos.list",
  "photos.read",
  "clipboard.read",
  "notifications.list",
  "system.info",
]);
export function isDeviceToolWrite(tool: DeviceToolName): boolean {
  return !readTools.has(tool);
}
export function deviceToolNeedsForeground(tool: DeviceToolName): boolean {
  return (
    tool.startsWith("clipboard.") ||
    tool === "location.current" ||
    tool === "system.open_url" ||
    tool === "system.call" ||
    tool === "system.compose_message"
  );
}

export const DeviceRegistrationSchema = z.strictObject({
  name: text,
  platform: z.enum([
    "ios",
    "android",
    "macos",
    "windows",
    "linux",
    "web",
    "watchos",
    "visionos",
    "harmonyos",
  ]),
  capabilities: z
    .array(DeviceToolNameSchema)
    .max(100)
    .default([])
    .refine((v) => new Set(v).size === v.length, "Duplicate capability"),
});
export type DeviceRegistration = z.infer<typeof DeviceRegistrationSchema>;
export const DeviceToolCapabilitiesSchema = z.strictObject({
  deviceId: DeviceToolIdSchema,
  revision,
  capabilities: DeviceRegistrationSchema.shape.capabilities,
});
export const DeviceToolsScopeSchema = z.enum([
  "device-tools:manage",
  "device-tools:request",
  "device-tools:execute",
  "device-tools:result",
]);
export type DeviceToolsScope = z.infer<typeof DeviceToolsScopeSchema>;
export const DeviceToolEnqueueSchema = z.strictObject({
  requestId: DeviceToolIdSchema,
  agentId: DeviceToolIdSchema,
  permissionId: DeviceToolIdSchema,
  deadline: DeviceToolTimeSchema,
  call: DeviceToolCallSchema,
  deviceId: DeviceToolIdSchema.optional(),
  queueIfOffline: z.boolean().default(false),
});
export const DeviceToolReviseSchema = z.strictObject({
  requestId: DeviceToolIdSchema,
  revision,
  deadline: DeviceToolTimeSchema,
  call: DeviceToolCallSchema,
});
export const DeviceToolConfirmationSchema = z.strictObject({
  requestId: DeviceToolIdSchema,
  revision,
  confirmationId: DeviceToolIdSchema,
  allow: z.boolean(),
});
export const DeviceToolStateSchema = z.enum([
  "pending",
  "confirmed",
  "executing",
  "succeeded",
  "failed",
  "unknown",
  "expired",
]);
export const DeviceToolErrorSchema = z.strictObject({
  code: z.enum([
    "unsupported",
    "permission_denied",
    "unavailable",
    "invalid_request",
    "native_error",
    "ambiguous",
  ]),
  message: z.string().min(1).max(2000),
});
export const DeviceToolOutcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("succeeded"), output: z.json() }),
  z.strictObject({ status: z.literal("failed"), error: DeviceToolErrorSchema }),
  z.strictObject({ status: z.literal("unknown"), error: DeviceToolErrorSchema }),
]);
const delivery = { requestId: DeviceToolIdSchema, revision, claimId: DeviceToolIdSchema };
export const DeviceToolReceiptSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...delivery,
    resultId: DeviceToolIdSchema,
    status: z.literal("succeeded"),
    output: z.json(),
  }),
  z.strictObject({
    ...delivery,
    resultId: DeviceToolIdSchema,
    status: z.literal("failed"),
    error: DeviceToolErrorSchema,
  }),
  z.strictObject({
    ...delivery,
    resultId: DeviceToolIdSchema,
    status: z.literal("unknown"),
    error: DeviceToolErrorSchema,
  }),
]);
export type DeviceToolReceipt = z.infer<typeof DeviceToolReceiptSchema>;
export type DeviceToolOutcome = z.infer<typeof DeviceToolOutcomeSchema>;
export const DeviceToolReceiptAckSchema = z.strictObject({
  ...delivery,
  resultId: DeviceToolIdSchema,
  ownerId: DeviceToolIdSchema,
  deviceId: DeviceToolIdSchema,
});
export type DeviceToolReceiptAck = z.infer<typeof DeviceToolReceiptAckSchema>;
export const DeviceToolClaimSchema = z
  .strictObject({
    ...delivery,
    ownerId: DeviceToolIdSchema,
    deviceId: DeviceToolIdSchema,
    registrationRevision: revision,
    agentId: DeviceToolIdSchema,
    permissionId: DeviceToolIdSchema,
    deadline: DeviceToolTimeSchema,
    call: DeviceToolCallSchema,
    confirmed: z.boolean(),
  })
  .refine(
    (v) => v.confirmed === isDeviceToolWrite(v.call.tool),
    "Write claims require device confirmation; reads do not grant write authority",
  );
export type DeviceToolClaim = z.infer<typeof DeviceToolClaimSchema>;
export const DeviceToolRequestSchema = z.strictObject({
  ...DeviceToolEnqueueSchema.shape,
  ownerId: DeviceToolIdSchema,
  deviceId: DeviceToolIdSchema,
  registrationRevision: revision,
  revision,
  state: DeviceToolStateSchema,
  confirmationId: DeviceToolIdSchema.nullable(),
  claimId: DeviceToolIdSchema.nullable(),
  createdAt: DeviceToolTimeSchema,
  reason: z.string().nullable(),
});
export type DeviceToolRequest = z.infer<typeof DeviceToolRequestSchema>;
export interface DeviceToolIdentity {
  ownerId: string;
  deviceId?: string;
}

/** Parent transport authenticates the principal separately; lifecycle/timer hooks are not RPC actions. */
export const DeviceToolsDispatchSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("register"), registration: DeviceRegistrationSchema }),
  z.strictObject({ action: z.literal("connect") }),
  z.strictObject({ action: z.literal("devices") }),
  z.strictObject({ action: z.literal("set_primary"), deviceId: DeviceToolIdSchema.nullable() }),
  z.strictObject({ action: z.literal("set_capabilities"), change: DeviceToolCapabilitiesSchema }),
  z.strictObject({ action: z.literal("revoke"), deviceId: DeviceToolIdSchema }),
  z.strictObject({ action: z.literal("enqueue"), request: DeviceToolEnqueueSchema }),
  z.strictObject({ action: z.literal("get"), requestId: DeviceToolIdSchema }),
  z.strictObject({ action: z.literal("next_confirmation") }),
  z.strictObject({ action: z.literal("confirm"), confirmation: DeviceToolConfirmationSchema }),
  z.strictObject({ action: z.literal("claim") }),
  z.strictObject({ action: z.literal("receipt"), receipt: DeviceToolReceiptSchema }),
  z.strictObject({ action: z.literal("reconcile") }),
  z.strictObject({ action: z.literal("cancel"), requestId: DeviceToolIdSchema }),
  z.strictObject({ action: z.literal("revise"), change: DeviceToolReviseSchema }),
]);
export type DeviceToolsDispatch = z.infer<typeof DeviceToolsDispatchSchema>;

/** Stable equality for durable request/result IDs independent of JSON object key order. */
export function deviceToolCanonicalJson(value: unknown): string {
  function order(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(order);
    if (v !== null && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, item]) => [k, order(item)]),
      );
    return v;
  }
  return JSON.stringify(order(value));
}
