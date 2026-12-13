import {
  isPersonaOperation,
  type PersonaJson,
  type PersonaLane,
  type PersonaModule,
} from "@getpaseo/protocol/persona-rpc";

export type Capabilities = Record<string, unknown>;
export interface PersonaTransport {
  personaQuery(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options?: { requestId?: string; timeout?: number },
  ): Promise<PersonaJson>;
  personaMutate(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options?: { requestId?: string; timeout?: number },
  ): Promise<PersonaJson>;
}
const mediaGates: Record<string, string> = {
  "recordings.transcribe": "mediaTranscription",
  "recordings.materials": "mediaMaterials",
  "minutes.generate": "mediaMinutes",
  "effects.reconcile": "mediaEffects",
  "reviews.day": "mediaSummary",
  "reviews.week": "mediaSummary",
  "reviews.confirm_action": "mediaConfirmAction",
  "reviews.voice": "mediaVoiceArtifact",
  "reviews.schedule": "mediaCalendar",
  "schedules.create": "mediaCalendar",
  "schedules.delete": "mediaCalendarCancel",
  "calls.dispatch": "mediaCalls",
  "calls.reconcile": "mediaCalls",
  "calls.pickup": "mediaCalls",
  "calls.cancel": "mediaCalls",
  "calls.event": "mediaCallOutcomes",
  "subscriptions.poll": "mediaSubscriptions",
  "subscriptions.deliver": "mediaSubscriptions",
  "subscriptions.recover_poll": "mediaSubscriptions",
  "subscriptions.reconcile_deliveries": "mediaSubscriptions",
};
export function queryAvailable(
  module: PersonaModule,
  operation: string,
  capabilities: Capabilities,
) {
  if (!isPersonaOperation(module, "query", operation)) return false;
  const operations = capabilities.operations as Record<string, { query?: string[] }> | undefined;
  return !operations || operations[module]?.query?.includes(operation) === true;
}
// oxlint-disable-next-line complexity -- Exact operation gates are deliberately explicit and independently tested.
export function operationAvailable(
  module: PersonaModule,
  operation: string,
  capabilities: Capabilities,
): boolean {
  if (!isPersonaOperation(module, "mutate", operation)) return false;
  const operations = capabilities.operations as Record<string, { mutate?: string[] }> | undefined;
  if (operations && !operations[module]?.mutate?.includes(operation)) return false;
  if (module === "extension-compatibility")
    return (
      capabilities[
        ["start", "call", "stop"].includes(operation) ? "extensionExecution" : "extensionMarket"
      ] === true
    );
  if (module === "native-host") {
    if (
      [
        "confirm",
        "claim",
        "receipt",
        "register",
        "connect",
        "disconnect",
        "nextConfirmation",
        "redeem",
      ].includes(operation)
    )
      return false;
    return capabilities.storage === true;
  }
  if (module === "domains" && operation.startsWith("health.")) return capabilities.health === true;
  if (module === "device-tools" && ["enqueue", "confirm", "revise"].includes(operation))
    return capabilities.nativeBridge === true;
  if (module === "personal-tasks" && ["launch", "launchPlan", "recover"].includes(operation))
    return capabilities.taskExecution === true;
  if (module === "knowledge-archive" && ["proposeLearning", "decideLearning"].includes(operation))
    return capabilities.memoryLearning === true;
  if (module === "inbox" && ["reply", "forward", "reconcileDelivery"].includes(operation))
    return capabilities.inboxDelivery === true;
  if (module === "personal-media" && mediaGates[operation])
    return capabilities[mediaGates[operation]] === true;
  if (module === "execution-mesh" && operation.startsWith("connection."))
    return capabilities.meshContinuation === true;
  if (module === "execution-mesh" && operation === "mutate")
    return capabilities.meshExecution === true;
  if (module === "execution-mesh" && operation.startsWith("password.")) return false;
  if (module === "personal-experience" && operation.startsWith("actions."))
    return capabilities.experienceActions === true;
  if (module === "personal-experience" && operation.startsWith("shares."))
    return capabilities.assistantShares === true;
  if (module === "personal-experience" && operation === "send")
    return capabilities.experienceSend === true;
  if (module === "connector-runtime" && operation === "sendMail")
    return capabilities.mailSend === true;
  return capabilities.storage === true;
}
export function validateRequest(
  module: PersonaModule,
  lane: PersonaLane,
  operation: string,
  input: unknown,
): PersonaJson {
  if (!isPersonaOperation(module, lane, operation))
    throw new Error("此操作未接入当前 Persona 协议");
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("操作参数必须是对象");
  for (const key of [
    "ownerId",
    "scopeId",
    "scope",
    "principal",
    "principalId",
    "actorId",
    "permissions",
    "projectIds",
    "assistantIds",
    "healthGrantId",
  ])
    if (Object.hasOwn(input, key)) throw new Error(`禁止客户端指定身份字段：${key}`);
  return JSON.parse(
    JSON.stringify(input, (_key, value) => {
      if (typeof value === "number" && !Number.isFinite(value))
        throw new Error("数值必须为有限数字");
      return value;
    }),
  ) as PersonaJson;
}
export function decodeExportBytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (!value || typeof value !== "object") throw new Error("导出字节格式无效");
  const keys = Object.keys(value);
  if (!keys.length || keys.length > 32 * 1024 * 1024 || keys.some((key, i) => key !== String(i)))
    throw new Error("导出字节不完整或超出大小限制");
  const bytes = Object.values(value);
  if (bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255))
    throw new Error("导出字节内容无效");
  return Uint8Array.from(bytes);
}
export function errorMessage(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return `${code ? `[${code}] ` : ""}${error instanceof Error ? error.message : String(error)}`;
}
export function requestKey(prefix = "ui"): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}
// Ignore only UI-generated correlation IDs when identifying a retry of the same intent.
export function intentFingerprint(operation: string, request: PersonaJson): string {
  const correlationKeys = new Set(["idempotencyKey", "clientSubmitId", "batchId"]);
  if (
    /(^|\.)(create|createGoal|createFolder|writeFact|writeRule|writeReading)$/.test(operation) ||
    ["submit", "subscriptions.push"].includes(operation)
  )
    correlationKeys.add("id");
  if (["batchDone", "merge", "reply", "forward", "convertToTodo"].includes(operation))
    correlationKeys.add("actionId");
  if (["calls.create", "subscriptions.push"].includes(operation)) correlationKeys.add("key");
  return JSON.stringify([operation, request], (key, value) =>
    correlationKeys.has(key) &&
    typeof value === "string" &&
    /^[a-z]+-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)
      ? "<generated>"
      : value,
  );
}
