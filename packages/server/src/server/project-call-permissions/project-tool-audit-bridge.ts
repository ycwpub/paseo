import path from "node:path";
import type { AgentLaunchContext } from "../agent/agent-sdk-types.js";
import { loadPersistedConfig } from "../persisted-config.js";
import { readProjectConfigForProject } from "../project/project-config-storage.js";
import {
  auditProjectToolCall,
  type ProjectToolAuditInvocation,
  type ProjectToolAuditRecord,
  type ProjectToolAuditResult,
} from "./project-tool-auditor.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

const TOOL_AUDIT_CONTEXT_ENV = "PASEO_PROJECT_TOOL_AUDIT_CONTEXT";
const CODEX_TOOL_AUDIT_COMMAND =
  'if [ -n "$PASEO_AGENT_ID" ]; then "${PASEO_HOOK_CLI:-paseo}" hooks "${PASEO_AGENT_PROVIDER:-codex}" ProjectToolAudit; fi';
const CODEX_TOOL_AUDIT_COMMAND_WINDOWS =
  'if defined PASEO_AGENT_ID (if defined PASEO_HOOK_CLI ("%PASEO_HOOK_CLI%" hooks "%PASEO_AGENT_PROVIDER%" ProjectToolAudit) else (paseo hooks "%PASEO_AGENT_PROVIDER%" ProjectToolAudit)) else (exit /b 0)';

interface SerializedProjectToolAuditContext {
  version: 1;
  paseoHome: string;
  projectId: string | null;
  projectName: string | null;
  rootPath: string | null;
  workspaceId?: string;
  agentId: string;
  cwd: string;
}

export interface CreateProjectToolAuditLaunchContextInput {
  paseoHome: string;
  projectId: string | null;
  projectName?: string | null;
  provider: string;
  rootPath: string | null;
  workspaceId?: string;
  agentId: string;
  cwd: string;
  hookCliPath: string;
}

type ProjectToolAuditLaunchContext = Required<
  Pick<AgentLaunchContext, "projectToolAuditor" | "projectToolAuditHook">
> & {
  env: Record<string, string>;
};

function serializeContext(context: SerializedProjectToolAuditContext): string {
  return Buffer.from(JSON.stringify(context), "utf8").toString("base64url");
}

function parseContext(value: string): SerializedProjectToolAuditContext {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    if (
      parsed.version !== 1 ||
      typeof parsed.paseoHome !== "string" ||
      !(typeof parsed.projectId === "string" || parsed.projectId === null) ||
      !(
        typeof parsed.projectName === "string" ||
        parsed.projectName === null ||
        parsed.projectName === undefined
      ) ||
      !(typeof parsed.rootPath === "string" || parsed.rootPath === null) ||
      typeof parsed.agentId !== "string" ||
      typeof parsed.cwd !== "string"
    ) {
      throw new Error("invalid fields");
    }
    return {
      ...(parsed as unknown as SerializedProjectToolAuditContext),
      projectName: typeof parsed.projectName === "string" ? parsed.projectName : null,
    };
  } catch {
    throw new Error("Invalid Project tool audit context");
  }
}

function appendAuditRecord(
  paseoHome: string,
  projectName: string | null,
  record: ProjectToolAuditRecord,
): Promise<void> {
  return new SecurityRequestHistoryStore({
    directory: path.join(paseoHome, "audit"),
  }).appendToolAudit({
    projectId: record.projectId ?? null,
    projectName,
    ...(record.workspaceId ? { workspaceId: record.workspaceId } : {}),
    agentId: record.agentId,
    provider: record.provider,
    toolName: record.toolName,
    ...(record.parameters ? { parameters: record.parameters } : {}),
    allowed: record.allowed,
    reason: record.reason,
    matchedRuleId: record.matchedRuleId,
    deniedLayer: record.deniedLayer,
    hookStatus: record.hookStatus,
    durationMs: record.durationMs,
  });
}

async function auditWithContext(
  context: SerializedProjectToolAuditContext,
  input: {
    provider: string;
    toolName: string;
    toolInput: unknown;
    callId?: string;
  },
): Promise<ProjectToolAuditResult> {
  const config = context.projectId
    ? readProjectConfigForProject({
        paseoHome: context.paseoHome,
        project: {
          projectId: context.projectId,
          rootPath: context.rootPath,
        },
      })
    : null;
  if (config && !config.ok) {
    throw new Error(`Unable to read Project tool audit policy: ${config.error.code}`);
  }
  const invocation: ProjectToolAuditInvocation = {
    version: 1,
    provider: input.provider,
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
    agentId: context.agentId,
    cwd: context.cwd,
    ...(input.callId ? { callId: input.callId } : {}),
    tool: {
      name: input.toolName,
      input: input.toolInput,
    },
  };
  const globalPolicy = loadPersistedConfig(context.paseoHome).daemon?.toolAudit;
  const projectPolicy = config?.ok ? config.config?.project?.permissions?.toolAudit : undefined;
  return await auditProjectToolCall({
    policies: {
      global: globalPolicy,
      project: projectPolicy,
    },
    invocation,
    ...(globalPolicy?.enabled === true || projectPolicy?.enabled === true
      ? {
          appendAudit: (record: ProjectToolAuditRecord) =>
            appendAuditRecord(context.paseoHome, context.projectName, record),
        }
      : {}),
  });
}

export function createProjectToolAuditLaunchContext(
  input: CreateProjectToolAuditLaunchContextInput,
): ProjectToolAuditLaunchContext {
  const serializedContext = serializeContext({
    version: 1,
    paseoHome: input.paseoHome,
    projectId: input.projectId,
    projectName: input.projectName ?? null,
    rootPath: input.rootPath,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    agentId: input.agentId,
    cwd: input.cwd,
  });
  return {
    env: {
      PASEO_HOOK_CLI: input.hookCliPath,
      PASEO_AGENT_PROVIDER: input.provider,
      [TOOL_AUDIT_CONTEXT_ENV]: serializedContext,
    },
    projectToolAuditor: {
      audit: (request) => auditWithContext(parseContext(serializedContext), request),
    },
    projectToolAuditHook: {
      command: CODEX_TOOL_AUDIT_COMMAND,
      commandWindows: CODEX_TOOL_AUDIT_COMMAND_WINDOWS,
      timeoutSec: 35,
    },
  };
}

function readString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export async function auditNativeProjectToolCall(input: {
  provider: string;
  serializedContext: string;
  nativeInput: unknown;
}): Promise<ProjectToolAuditResult> {
  const context = parseContext(input.serializedContext);
  const nativeInput =
    input.nativeInput && typeof input.nativeInput === "object"
      ? (input.nativeInput as Record<string, unknown>)
      : {};
  const toolName = readString(nativeInput, ["tool_name", "toolName", "name"]);
  if (!toolName) {
    throw new Error("Project tool audit input is missing the tool name");
  }
  return await auditWithContext(context, {
    provider: input.provider,
    toolName,
    toolInput: nativeInput.tool_input ?? nativeInput.toolInput ?? nativeInput.input ?? null,
    callId: readString(nativeInput, ["tool_use_id", "toolUseId", "call_id", "callId"]),
  });
}
