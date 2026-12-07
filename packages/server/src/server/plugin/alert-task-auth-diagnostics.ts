import {
  AlertTaskAuthBindingSchema,
  AlertTaskAuthInspectionSchema,
  type AlertTaskAuthBinding,
  type AlertTaskAuthInspection,
  type AlertTaskCheckResult,
  type AlertTaskOriginalResources,
  type AlertTroubleshooterConfig,
  type AlertTroubleshooterTask,
} from "@getpaseo/protocol/messages";
import type { BambooBotCredentialResolver } from "./bamboo-bot-credential-resolver.js";
import type { ProjectNetworkEnforcer } from "../project-call-permissions/project-network-enforcer.js";
import { execCommand } from "../../utils/spawn.js";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import { projectAlertTaskBusinessProgress } from "./alert-task-business-progress.js";

const MAX_OUTPUT = 256 * 1024;
const TIMEOUT_MS = 15_000;

export function unknownTaskAuth(
  source: AlertTaskAuthBinding["source"] = "unknown",
): AlertTaskAuthBinding {
  return {
    source,
    appId: null,
    botId: null,
    botSource: "unknown",
    credentialId: null,
    channel: "unknown",
    bytedcliProfile: null,
    larkCliProfile: null,
    credentialRevision: null,
    actorOpenId: null,
    expiresAt: null,
  };
}

const IDENTITY_FIELDS = [
  "appId",
  "botId",
  "botSource",
  "credentialId",
  "channel",
  "bytedcliProfile",
  "larkCliProfile",
  "actorOpenId",
] as const;

export function taskAuthMismatches(
  original: AlertTaskAuthBinding,
  current: AlertTaskAuthBinding,
): AlertTaskAuthInspection["mismatches"] {
  return IDENTITY_FIELDS.filter(
    (key) =>
      original[key] !== null && original[key] !== "unknown" && current[key] !== original[key],
  );
}

export function hasKnownTaskIdentity(binding: AlertTaskAuthBinding): boolean {
  if (!binding.appId || binding.channel === "unknown" || !binding.bytedcliProfile) return false;
  if (binding.botSource === "existing") return Boolean(binding.botId);
  if (binding.botSource === "custom") return Boolean(binding.credentialId);
  return binding.source === "original_agent_launch";
}

export function originalTaskResources(root: string): AlertTaskOriginalResources {
  const match =
    /^https:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\/wiki\/([a-zA-Z0-9_-]{1,256})$/u.exec(
      root,
    );
  if (!match || root.length > 2048) return {};
  try {
    const url = new URL(root);
    return { attributionRecordRoot: { kind: "wiki", url: url.href, nodeToken: match[1]! } };
  } catch {
    return {};
  }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function publicId(value: unknown): string | null {
  return typeof value === "string" && /^[a-zA-Z0-9_.:@-]{1,256}$/u.test(value) ? value : null;
}

function envelopes(text: unknown): Record<string, unknown>[] {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_OUTPUT) return [];
  try {
    return [record(JSON.parse(text))];
  } catch {
    /* CLI notices can be separate JSON lines. */
  }
  return text
    .split("\n")
    .slice(0, 100)
    .flatMap((line) => {
      try {
        return [record(JSON.parse(line))];
      } catch {
        return [];
      }
    });
}

function cliIdentity(value: Record<string, unknown>): AlertTaskAuthBinding {
  const data = { ...value, ...record(value.data) };
  const identity = data.identity;
  const channel = identity === "bot" || identity === "user" ? identity : "unknown";
  const actor = record(data.onBehalfOf);
  const expiresAt =
    typeof data.expiresAt === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u.test(data.expiresAt)
      ? data.expiresAt
      : null;
  return {
    ...unknownTaskAuth(),
    appId: publicId(data.appId),
    channel,
    larkCliProfile: publicId(data.profile),
    actorOpenId: publicId(actor.openId ?? data.openId),
    expiresAt,
  };
}

function classifiedFailure(value: unknown): AlertTaskCheckResult["code"] | null {
  const envelope = record(value);
  const nested = record(envelope.data);
  const nestedFailure = Object.keys(nested).length ? classifiedFailure(nested) : null;
  if (nestedFailure) return nestedFailure;
  const error = record(envelope.error);
  const notice = record(envelope._notice);
  const data = { ...envelope, ...record(envelope.data) };
  if (data.tokenStatus === "expired") return "token_expired";
  if (data.available === false) return "current_identity_unavailable";
  const keys = [
    envelope.code,
    envelope.type,
    envelope.subtype,
    error.code,
    error.type,
    error.subtype,
    notice.code,
    notice.type,
    notice.subtype,
  ];
  if (
    keys.some(
      (key) =>
        key === "PROJECT_STRICT_NETWORK_UNAVAILABLE" ||
        key === "PROJECT_CALL_DENIED" ||
        key === "network_denied",
    )
  )
    return "network_denied";
  if (keys.some((key) => key === "token_expired" || key === "TOKEN_EXPIRED" || key === 99991668))
    return "token_expired";
  if (keys.some((key) => key === "scope_missing" || key === "missing_scope" || key === 99991672))
    return "scope_missing";
  if (
    keys.some(
      (key) =>
        key === "permission_denied" ||
        key === "access_denied" ||
        key === "PermissionError" ||
        key === 99991663,
    )
  )
    return "permission_denied";
  if (
    keys.some(
      (key) =>
        key === "NetworkError" ||
        key === "network_failed" ||
        key === "ENOTFOUND" ||
        key === "ECONNREFUSED" ||
        key === "ETIMEDOUT",
    )
  )
    return "network_failed";
  if (
    [envelope.type, error.type, notice.type].includes("AuthError") ||
    (envelope.code !== undefined && envelope.code !== 0) ||
    envelope.ok === false ||
    envelope.success === false ||
    (envelope.error !== undefined && envelope.error !== null) ||
    Object.keys(notice).length
  )
    return "cli_failed";
  return null;
}

function check(
  status: AlertTaskCheckResult["status"],
  code: AlertTaskCheckResult["code"],
): AlertTaskCheckResult {
  return { status, code };
}

function actualIdentityMismatches(original: AlertTaskAuthBinding, actual: AlertTaskAuthBinding) {
  return (["appId", "channel", "larkCliProfile", "actorOpenId"] as const).filter(
    (key) =>
      original[key] !== null &&
      original[key] !== "unknown" &&
      actual[key] !== null &&
      actual[key] !== "unknown" &&
      original[key] !== actual[key],
  );
}

export interface AlertTaskDiagnosticsPorts {
  progressPlugin?: "bamboo" | "argos";
  peek(projectId: string, taskId: string): Promise<AlertTroubleshooterTask | null>;
  currentConfig(projectId: string): Promise<AlertTroubleshooterConfig | null>;
  resolver: Pick<BambooBotCredentialResolver, "taskAuthBinding" | "commandEnvironment">;
  network: Pick<ProjectNetworkEnforcer, "prepareScopedExecutionEnvironment">;
  executor?: { execCommand: typeof execCommand; findExecutable: typeof findExecutable };
  now?: () => Date;
  originalBinding?(task: AlertTroubleshooterTask): Promise<AlertTaskAuthBinding | null>;
  hostPersonalOAuthStatus?(): Promise<"authorized" | "unauthorized" | "unknown">;
}

interface CommandResult {
  failure: AlertTaskCheckResult["code"] | null;
  values: Record<string, unknown>[];
}
type ManagedRead = (args: string[]) => Promise<CommandResult>;

function applyFailure(
  result: AlertTaskAuthInspection,
  phase: "identity" | "resource",
  code: AlertTaskCheckResult["code"],
) {
  result[phase] = check("failed", code);
  if (phase === "identity") result.resource = check("not_checkable", code);
  if (code === "network_denied" || code === "network_failed")
    result.network = check("failed", code);
  if (code === "scope_missing") result.scope = check("failed", code);
}

function rejectActualMismatch(result: AlertTaskAuthInspection, actual: AlertTaskAuthBinding) {
  const mismatches = actualIdentityMismatches(result.original, actual);
  if (!mismatches.length) return false;
  result.actual = actual;
  result.mismatches = [...new Set([...result.mismatches, ...mismatches])];
  result.identity = check("mismatch", "identity_mismatch");
  result.resource = check("not_checkable", "identity_mismatch");
  return true;
}

function verifyActualIdentity(result: AlertTaskAuthInspection, whoami: CommandResult): boolean {
  if (whoami.failure) {
    applyFailure(result, "identity", whoami.failure);
    return false;
  }
  const actual = cliIdentity(whoami.values[0] ?? {});
  result.actual = actual;
  if (rejectActualMismatch(result, actual)) return false;
  const original = result.original;
  if (
    !actual.appId ||
    actual.channel === "unknown" ||
    (original.actorOpenId && !actual.actorOpenId) ||
    (original.larkCliProfile && !actual.larkCliProfile)
  ) {
    result.identity = check("unknown", "identity_unproven");
    result.resource = check("not_checkable", "identity_unproven");
    return false;
  }
  result.identity = check("verified", "identity_verified");
  return true;
}

function canValidate(
  result: AlertTaskAuthInspection,
  config: AlertTroubleshooterConfig | null,
): config is AlertTroubleshooterConfig {
  if (!hasKnownTaskIdentity(result.original)) {
    result.identity = check("not_checkable", "original_binding_unknown");
    result.resource = check("not_checkable", "original_binding_unknown");
    return false;
  }
  if (result.mismatches.length) {
    result.identity = check("mismatch", "identity_mismatch");
    result.resource = check("not_checkable", "identity_mismatch");
    return false;
  }
  const resource = result.originalResources?.attributionRecordRoot;
  if (
    !resource ||
    originalTaskResources(resource.url).attributionRecordRoot?.nodeToken !== resource.nodeToken
  ) {
    result.resource = check("not_checkable", "original_resource_unknown");
    return false;
  }
  if (!config || !hasKnownTaskIdentity(result.current)) {
    result.identity = check("not_checkable", "current_identity_unavailable");
    result.resource = check("not_checkable", "current_identity_unavailable");
    return false;
  }
  return true;
}

async function validateOriginalResource(result: AlertTaskAuthInspection, run: ManagedRead) {
  const resource = result.originalResources?.attributionRecordRoot;
  if (!resource) return;
  const read = await run([
    "wiki",
    "+node-get",
    "--node-token",
    resource.nodeToken,
    "--format",
    "json",
  ]);
  if (rejectActualMismatch(result, cliIdentity(read.values[0] ?? {}))) return;
  if (read.failure) {
    applyFailure(result, "resource", read.failure);
    return;
  }
  const success = read.values.some(
    (value) =>
      (value.ok === true || value.code === 0) && Object.keys(record(value.data)).length > 0,
  );
  result.resource = success ? check("verified", "read_ok") : check("unknown", "invalid_output");
  if (success) result.network = check("verified", "network_ok");
  // Resource readback is not a write/publish/send permission probe.
}

export class AlertTaskAuthDiagnostics {
  constructor(private readonly ports: AlertTaskDiagnosticsPorts) {}
  async inspect(
    projectId: string,
    taskId: string,
    validateResource = false,
  ): Promise<AlertTaskAuthInspection> {
    const task = await this.ports.peek(projectId, taskId);
    if (!task) throw new Error("任务不存在或无法读取");
    const config = await this.ports.currentConfig(projectId);
    const result = await this.snapshot(task, config);
    if (this.ports.progressPlugin)
      result.businessProgress = await projectAlertTaskBusinessProgress(
        this.ports.progressPlugin,
        task,
      );
    if (validateResource) {
      result.checkedAt = (this.ports.now?.() ?? new Date()).toISOString();
      result.attempted = result.current;
      if (canValidate(result, config)) await this.validate(projectId, task, config, result);
    }
    return AlertTaskAuthInspectionSchema.parse(result);
  }

  private async snapshot(
    task: AlertTroubleshooterTask,
    config: AlertTroubleshooterConfig | null,
  ): Promise<AlertTaskAuthInspection> {
    const original = AlertTaskAuthBindingSchema.parse(
      task.originalAuth ?? (await this.ports.originalBinding?.(task)) ?? unknownTaskAuth(),
    );
    let current = unknownTaskAuth("current_config");
    try {
      if (config)
        current = AlertTaskAuthBindingSchema.parse(
          await this.ports.resolver.taskAuthBinding(config),
        );
    } catch {
      /* No raw resolver errors leave this boundary. */
    }
    return {
      taskId: task.id,
      original,
      current,
      originalResources: task.originalResources,
      effectiveCredentialRevision: task.effectiveCredentialRevision ?? null,
      hostPersonalOAuth: {
        source: "host_personal_oauth",
        status:
          (await this.ports.hostPersonalOAuthStatus?.().catch(() => "unknown" as const)) ??
          "unknown",
      },
      mismatches: taskAuthMismatches(original, current),
      identity: check("not_checked", "not_requested"),
      resource: check("not_checked", "not_requested"),
      scope: check("unknown", "identity_unproven"),
      network: check("not_checked", "not_requested"),
      checkedAt: null,
    };
  }

  private async validate(
    projectId: string,
    task: AlertTroubleshooterTask,
    config: AlertTroubleshooterConfig,
    result: AlertTaskAuthInspection,
  ): Promise<void> {
    let phase: "identity" | "resource" = "identity";
    try {
      const env = {
        ...(await this.ports.resolver.commandEnvironment(config)),
        ...(await this.ports.network.prepareScopedExecutionEnvironment({
          projectId,
          workspaceId: task.originalResources?.workspaceId,
          source: "plugin_process",
        })),
      };
      const executor = this.ports.executor ?? { findExecutable, execCommand };
      const executable = await executor.findExecutable("lark-cli", { env, probe: false });
      if (!executable) {
        applyFailure(result, "identity", "cli_unavailable");
        return;
      }
      const run: ManagedRead = async (args) => {
        const output = await executor.execCommand(executable, args, {
          env,
          cwd: task.originalResources?.workspaceCwd,
          timeout: TIMEOUT_MS,
          maxBuffer: MAX_OUTPUT,
          killSignal: "SIGKILL",
          shell: false,
        });
        const values = [...envelopes(output.stdout), ...envelopes(output.stderr)];
        const failure = values.map(classifiedFailure).find(Boolean);
        if (failure) return { failure, values };
        if (!values.length) return { failure: "invalid_output" as const, values };
        return { failure: null, values };
      };
      const whoami = await run(["whoami"]);
      if (!verifyActualIdentity(result, whoami)) return;
      phase = "resource";
      await validateOriginalResource(result, run);
    } catch (error) {
      const value = record(error);
      const fromOutput = [...envelopes(value.stdout), ...envelopes(value.stderr)]
        .map(classifiedFailure)
        .find(Boolean);
      const code = fromOutput ?? classifiedFailure(error) ?? "cli_failed";
      applyFailure(result, phase, code);
    }
  }
}
