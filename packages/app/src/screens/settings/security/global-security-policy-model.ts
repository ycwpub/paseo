import type {
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
  ProjectHttpsControlLevel,
} from "@getpaseo/protocol/messages";
import {
  projectToolAuditDraftToConfig,
  projectToolAuditToDraft,
  type ProjectHttpPermissionRuleDraft,
  type ProjectToolAuditDraft,
} from "@/projects/permissions/project-call-permissions-model";

export interface GlobalSecurityPolicyDraft {
  externalProxy: {
    enabled: boolean;
    captureHttpsPaths: boolean;
    httpsControlLevel: ProjectHttpsControlLevel;
    rules: ProjectHttpPermissionRuleDraft[];
  };
  toolAudit: ProjectToolAuditDraft;
}

let globalSecurityRowId = 0;

export function globalSecurityConfigToDraft(
  config: MutableDaemonConfig,
): GlobalSecurityPolicyDraft {
  return {
    externalProxy: {
      enabled: config.externalProxy.enabled,
      captureHttpsPaths: config.externalProxy.captureHttpsPaths === true,
      httpsControlLevel: config.externalProxy.httpsControlLevel ?? "weak",
      rules: config.externalProxy.rules.map((rule) =>
        Object.assign({}, rule, {
          enabled: rule.enabled !== false,
          rowId: `global-http-${++globalSecurityRowId}`,
        }),
      ),
    },
    toolAudit: projectToolAuditToDraft(config.toolAudit),
  };
}

export function globalSecurityDraftToPatch(
  draft: GlobalSecurityPolicyDraft,
  httpsPathCaptureAvailable: boolean,
  httpsControlLevelAvailable: boolean,
): MutableDaemonConfigPatch {
  const toolAuditConfig = projectToolAuditDraftToConfig({
    ...draft.toolAudit,
    configured: true,
  });
  const { defaultAction: _defaultAction, ...toolAudit } = toolAuditConfig!;
  return {
    externalProxy: {
      enabled: draft.externalProxy.enabled,
      ...(httpsPathCaptureAvailable
        ? { captureHttpsPaths: draft.externalProxy.captureHttpsPaths }
        : {}),
      ...(httpsControlLevelAvailable
        ? { httpsControlLevel: draft.externalProxy.httpsControlLevel }
        : {}),
      rules: draft.externalProxy.rules.map(({ rowId: _rowId, ...rule }) => ({
        ...rule,
        enabled: rule.enabled !== false,
      })),
    },
    toolAudit,
  };
}
