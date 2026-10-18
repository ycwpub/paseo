import { spawn } from "node:child_process";
import {
  combinePermissionLayers,
  evaluateToolPermissionLayer,
  evaluateProjectToolAuditPermission,
  type ProjectToolAuditDecisionReason,
  type ProjectToolAuditHook,
  type ProjectToolAuditPolicy,
  type PermissionLayerId,
} from "@getpaseo/protocol/messages";

const DEFAULT_HOOK_TIMEOUT_MS = 5_000;
const MAX_HOOK_INPUT_BYTES = 256 * 1024;
const MAX_HOOK_OUTPUT_BYTES = 64 * 1024;
const SAFE_HOOK_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "ComSpec",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
] as const;

export interface ProjectToolAuditInvocation {
  version: 1;
  provider: string;
  projectId?: string;
  workspaceId?: string;
  agentId: string;
  cwd: string;
  callId?: string;
  tool: {
    name: string;
    input: unknown;
  };
}

export interface ProjectToolAuditHookProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface ProjectToolAuditResult {
  allowed: boolean;
  reason:
    | ProjectToolAuditDecisionReason
    | "allowlist_miss"
    | "all_layers_allowed"
    | "no_allow_rules"
    | "hook_allowed"
    | "hook_denied"
    | "hook_failed";
  matchedRuleId: string | null;
  hookStatus: "not_run" | "allowed" | "denied" | "failed";
  deniedLayer?: PermissionLayerId | null;
  message?: string;
}

export interface ProjectToolAuditRecord {
  timestamp: string;
  projectId?: string;
  workspaceId?: string;
  agentId: string;
  provider: string;
  toolName: string;
  parameters?: string;
  allowed: boolean;
  reason: ProjectToolAuditResult["reason"];
  matchedRuleId: string | null;
  deniedLayer: PermissionLayerId | null;
  hookStatus: ProjectToolAuditResult["hookStatus"];
  durationMs: number;
}

export type ProjectToolAuditHookRunner = (input: {
  hook: ProjectToolAuditHook;
  invocation: ProjectToolAuditInvocation;
}) => Promise<ProjectToolAuditHookProcessResult>;

export function normalizeToolParameters(input: unknown): string {
  if (typeof input === "string") return input.trim();
  if (input && typeof input === "object" && "command" in input) {
    const command = (input as { command?: unknown }).command;
    if (typeof command === "string" && command.trim()) return command.trim();
  }
  if (input === null || input === undefined) return "";
  try {
    return JSON.stringify(input);
  } catch {
    return String(input);
  }
}

interface AuditProjectToolCallInput {
  policy?: ProjectToolAuditPolicy | null;
  policies?: {
    global?: ProjectToolAuditPolicy | null;
    project?: ProjectToolAuditPolicy | null;
  };
  invocation: ProjectToolAuditInvocation;
  runHook?: ProjectToolAuditHookRunner;
  appendAudit?: (record: ProjectToolAuditRecord) => Promise<void> | void;
}

interface HookDecisionOutput {
  allow: boolean;
  reason?: string;
}

function hookFailure(
  message: string,
  matchedRuleId: string | null,
  deniedLayer?: PermissionLayerId,
): ProjectToolAuditResult {
  return {
    allowed: false,
    reason: "hook_failed",
    matchedRuleId,
    hookStatus: "failed",
    ...(deniedLayer ? { deniedLayer } : {}),
    message,
  };
}

function parseHookDecision(
  result: ProjectToolAuditHookProcessResult,
  matchedRuleId: string | null,
  layer?: PermissionLayerId,
): ProjectToolAuditResult {
  if (result.exitCode !== 0) {
    return hookFailure(
      `Hook exited with code ${result.exitCode ?? "unknown"}`,
      matchedRuleId,
      layer,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return hookFailure("Hook returned invalid JSON", matchedRuleId, layer);
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { allow?: unknown }).allow !== "boolean"
  ) {
    return hookFailure("Hook returned invalid JSON decision", matchedRuleId, layer);
  }
  const decision = parsed as HookDecisionOutput;
  const message = typeof decision.reason === "string" ? decision.reason.trim() : "";
  return {
    allowed: decision.allow,
    reason: decision.allow ? "hook_allowed" : "hook_denied",
    matchedRuleId,
    hookStatus: decision.allow ? "allowed" : "denied",
    ...(!decision.allow && layer ? { deniedLayer: layer } : {}),
    ...(message ? { message } : {}),
  };
}

// oxlint-disable-next-line complexity
export async function auditProjectToolCall(
  input: AuditProjectToolCallInput,
): Promise<ProjectToolAuditResult> {
  const startedAt = Date.now();
  const request = {
    provider: input.invocation.provider,
    toolName: input.invocation.tool.name,
    parameters: normalizeToolParameters(input.invocation.tool.input),
  };
  const layeredPolicies = input.policies;
  const staticDecision = layeredPolicies
    ? combinePermissionLayers([
        evaluateToolPermissionLayer(layeredPolicies.global, request, "global_tool_audit"),
        evaluateToolPermissionLayer(layeredPolicies.project, request, "project_tool_audit"),
      ])
    : evaluateProjectToolAuditPermission(input.policy, request);
  let result: ProjectToolAuditResult;
  if (!staticDecision.allowed) {
    result = {
      allowed: false,
      reason: staticDecision.reason,
      matchedRuleId: staticDecision.matchedRuleId,
      hookStatus: "not_run",
      ...("deniedLayer" in staticDecision ? { deniedLayer: staticDecision.deniedLayer } : {}),
    };
  } else if (layeredPolicies) {
    const hooks = [
      {
        layer: "global_tool_audit" as const,
        policy: layeredPolicies.global,
      },
      {
        layer: "project_tool_audit" as const,
        policy: layeredPolicies.project,
      },
    ].filter(
      (
        entry,
      ): entry is {
        layer: "global_tool_audit" | "project_tool_audit";
        policy: ProjectToolAuditPolicy & { hook: ProjectToolAuditHook };
      } => entry.policy?.enabled === true && entry.policy.hook !== undefined,
    );
    result = {
      allowed: true,
      reason: staticDecision.reason,
      matchedRuleId: staticDecision.matchedRuleId,
      hookStatus: "not_run",
    };
    for (const entry of hooks) {
      try {
        const hookResult = await (input.runHook ?? runProjectToolAuditHook)({
          hook: entry.policy.hook,
          invocation: input.invocation,
        });
        result = parseHookDecision(hookResult, staticDecision.matchedRuleId, entry.layer);
      } catch (error) {
        result = hookFailure(
          error instanceof Error ? error.message : "Tool audit hook failed",
          staticDecision.matchedRuleId,
          entry.layer,
        );
      }
      if (!result.allowed) break;
    }
  } else {
    const policy = input.policy;
    if (policy?.enabled !== true || !policy.hook) {
      result = { ...staticDecision, hookStatus: "not_run" };
    } else {
      try {
        const hookResult = await (input.runHook ?? runProjectToolAuditHook)({
          hook: policy.hook,
          invocation: input.invocation,
        });
        result = parseHookDecision(hookResult, staticDecision.matchedRuleId);
      } catch (error) {
        result = hookFailure(
          error instanceof Error ? error.message : "Tool audit hook failed",
          staticDecision.matchedRuleId,
        );
      }
    }
  }
  await input.appendAudit?.({
    timestamp: new Date().toISOString(),
    ...(input.invocation.projectId ? { projectId: input.invocation.projectId } : {}),
    ...(input.invocation.workspaceId ? { workspaceId: input.invocation.workspaceId } : {}),
    agentId: input.invocation.agentId,
    provider: input.invocation.provider,
    toolName: input.invocation.tool.name,
    ...(request.parameters ? { parameters: request.parameters } : {}),
    allowed: result.allowed,
    reason: result.reason,
    matchedRuleId: result.matchedRuleId,
    deniedLayer: result.deniedLayer ?? null,
    hookStatus: result.hookStatus,
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return result;
}

export async function runProjectToolAuditHook(input: {
  hook: ProjectToolAuditHook;
  invocation: ProjectToolAuditInvocation;
}): Promise<ProjectToolAuditHookProcessResult> {
  const serialized = JSON.stringify(input.invocation);
  if (Buffer.byteLength(serialized) > MAX_HOOK_INPUT_BYTES) {
    throw new Error(`Tool audit hook input exceeds ${MAX_HOOK_INPUT_BYTES} bytes`);
  }

  return await new Promise<ProjectToolAuditHookProcessResult>((resolve, reject) => {
    const inheritedEnv = Object.fromEntries(
      SAFE_HOOK_ENV_KEYS.flatMap((key) => {
        const value = process.env[key];
        return value === undefined ? [] : [[key, value]];
      }),
    );
    const child = spawn(input.hook.command, input.hook.args ?? [], {
      cwd: input.invocation.cwd,
      env: {
        ...inheritedEnv,
        ...input.hook.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      settleError(
        new Error(
          `Tool audit hook timed out after ${input.hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS}ms`,
        ),
      );
    }, input.hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS);
    const settleError = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    };
    const append = (target: "stdout" | "stderr", chunk: Buffer) => {
      outputBytes += chunk.byteLength;
      if (outputBytes > MAX_HOOK_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        settleError(new Error(`Tool audit hook output exceeds ${MAX_HOOK_OUTPUT_BYTES} bytes`));
        return;
      }
      if (target === "stdout") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    child.on("error", (error) => settleError(error));
    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ stdout, stderr, exitCode });
    });
    child.stdin.on("error", (error) => settleError(error));
    child.stdin.end(serialized);
  });
}
