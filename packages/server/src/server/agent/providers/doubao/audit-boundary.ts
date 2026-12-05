import { z } from "zod";
import type { AgentLaunchContext } from "../../agent-sdk-types.js";
import { loadPersistedConfig } from "../../../persisted-config.js";
import { readProjectConfigForProject } from "../../../project/project-config-storage.js";

/**
 * The daemon supplies an audit bridge even with auditing disabled. Accept that inactive
 * bridge only after reading the authoritative policies; active policies must fail closed.
 */
export async function assertDoubaoAuditInactive(context?: AgentLaunchContext): Promise<void> {
  if (!context?.projectToolAuditor && !context?.projectToolAuditHook) return;
  const serialized = context.env?.PASEO_PROJECT_TOOL_AUDIT_CONTEXT;
  if (!serialized) throw new Error("Doubao does not support Project tool auditing");
  const audit = z
    .object({
      version: z.literal(1),
      paseoHome: z.string(),
      projectId: z.string().nullable(),
      rootPath: z.string().nullable(),
    })
    .parse(JSON.parse(Buffer.from(serialized, "base64url").toString("utf8")));
  const globalPolicy = loadPersistedConfig(audit.paseoHome).daemon?.toolAudit;
  const project = audit.projectId
    ? await readProjectConfigForProject({
        paseoHome: audit.paseoHome,
        project: { projectId: audit.projectId, rootPath: audit.rootPath },
      })
    : null;
  if (project && !project.ok) {
    throw new Error(`Unable to read Doubao Project tool audit policy: ${project.error.code}`);
  }
  if (
    globalPolicy?.enabled ||
    (project?.ok && project.config?.project?.permissions?.toolAudit?.enabled)
  ) {
    throw new Error("Doubao does not support enabled Project or daemon tool auditing");
  }
}
