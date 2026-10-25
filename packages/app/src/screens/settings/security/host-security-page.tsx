/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- Security rule rows bind edits to their draft identity. */
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SecurityRequestType } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { createProjectHttpPermissionRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import { HttpRuleRow } from "@/projects/permissions/project-call-permissions-editor";
import { ProjectToolAuditEditor } from "@/projects/permissions/project-tool-audit-editor";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { ProjectToolAuditRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import { SettingsGroup } from "@/screens/settings/settings-group";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import {
  globalSecurityConfigToDraft,
  globalSecurityDraftToPatch,
  type GlobalSecurityPolicyDraft,
} from "./global-security-policy-model";
import {
  createHttpRuleFromHistory,
  createToolRuleFromHistory,
  hasEquivalentHttpHistoryRule,
  hasEquivalentToolRule,
  hasEquivalentToolHistoryRule,
} from "./security-request-history-model";
import { SecurityRequestHistorySection } from "./security-request-history-section";
import { SecurityRequestHistoryLinks } from "./security-request-history-links";
import { SecurityRequestHistoryPage } from "./security-request-history-page";
import { SecurityRequestTypesPage } from "./security-request-types-page";
import { NetworkIsolationCard } from "./network-isolation-card";
import { useHelperInstall } from "./use-helper-install";

function historyRuleId(kind: "http" | "tool", action: "allow" | "deny"): string {
  return `history-${kind}-${action}-${Date.now().toString(36)}`;
}

export function HostSecurityPage({ serverId }: { serverId: string }) {
  const connected = useHostRuntimeIsConnected(serverId);
  const helperInstall = useHelperInstall(serverId);
  const externalProxyAvailable = useHostFeature(serverId, "projectExternalProxy");
  const commandMatchModesSupported = useHostFeature(serverId, "toolCommandMatchModes");
  const { config, isLoading, patchConfig } = useDaemonConfig(serverId);
  const [draft, setDraft] = useState<GlobalSecurityPolicyDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [securityRequestPage, setSecurityRequestPage] = useState<"history" | "types" | null>(null);

  useEffect(() => {
    if (config) setDraft(globalSecurityConfigToDraft(config));
  }, [config]);

  const save = useCallback(async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await patchConfig(globalSecurityDraftToPatch(draft));
      setNotice("安全策略已保存");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  }, [draft, patchConfig]);

  const addHistoryRule = useCallback(
    (action: "allow" | "deny", requestType: SecurityRequestType) => {
      if (!draft) return;
      if (requestType.kind === "http") {
        if (hasEquivalentHttpHistoryRule(draft.externalProxy.rules, requestType, action)) {
          throw new Error(action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中");
        }
        setDraft({
          ...draft,
          externalProxy: {
            ...draft.externalProxy,
            rules: [
              ...draft.externalProxy.rules,
              createHttpRuleFromHistory(requestType, action, historyRuleId("http", action)),
            ],
          },
        });
        return;
      }
      if (hasEquivalentToolHistoryRule(draft.toolAudit.rules, requestType, action)) {
        throw new Error(action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中");
      }
      setDraft({
        ...draft,
        toolAudit: {
          ...draft.toolAudit,
          configured: true,
          rules: [
            ...draft.toolAudit.rules,
            createToolRuleFromHistory(requestType, action, historyRuleId("tool", action)),
          ],
        },
      });
    },
    [draft],
  );
  const addEditedToolRule = useCallback(
    (rule: ProjectToolAuditRuleDraft) => {
      if (!draft) return;
      if (hasEquivalentToolRule(draft.toolAudit.rules, rule)) {
        throw new Error(
          rule.action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中",
        );
      }
      setDraft({
        ...draft,
        toolAudit: {
          ...draft.toolAudit,
          configured: true,
          rules: [...draft.toolAudit.rules, rule],
        },
      });
    },
    [draft],
  );
  const openToolHistory = useCallback(() => setSecurityRequestPage("history"), []);
  const openToolTypes = useCallback(() => setSecurityRequestPage("types"), []);
  const closeSecurityRequestPage = useCallback(() => setSecurityRequestPage(null), []);

  if (!draft) {
    return (
      <Text style={settingsStyles.rowHint}>
        {isLoading ? "正在加载安全策略…" : "无法读取安全策略"}
      </Text>
    );
  }
  if (securityRequestPage === "history") {
    return (
      <SecurityRequestHistoryPage
        serverId={serverId}
        scope="global"
        onBack={closeSecurityRequestPage}
      />
    );
  }
  if (securityRequestPage === "types") {
    return (
      <SecurityRequestTypesPage
        serverId={serverId}
        scope="global"
        onBack={closeSecurityRequestPage}
        onAddRule={addEditedToolRule}
      />
    );
  }

  return (
    <View testID="host-security-page">
      <SettingsGroup
        title="安全"
        info="配置 Host 全局外部代理和工具调用审核。关闭时对应全局层不拦截。"
      >
        <SettingsSection title="全局外部代理" flush>
          <View style={styles.switchRow}>
            <View style={styles.copy}>
              <Text style={settingsStyles.rowTitle}>外部代理</Text>
              <Text style={settingsStyles.rowHint}>
                {externalProxyAvailable
                  ? "新启动的 Project 任务通过隔离代理联网。黑名单优先，存在白名单时必须命中。"
                  : "外部代理需要 Debian、VE Linux 或通过网络隔离自检的 macOS Host。"}
              </Text>
            </View>
            <Switch
              value={draft.externalProxy.enabled}
              disabled={
                !connected ||
                (!draft.externalProxy.enabled &&
                  (!externalProxyAvailable || !helperInstall.canEnableProxy))
              }
              onValueChange={(enabled) =>
                setDraft({
                  ...draft,
                  externalProxy: { ...draft.externalProxy, enabled },
                })
              }
              accessibilityLabel="启用全局外部代理"
              testID="host-security-external-proxy-enabled"
            />
          </View>
          <NetworkIsolationCard serverId={serverId} controller={helperInstall} />
        </SettingsSection>
        {draft.externalProxy.enabled ? (
          <SettingsSection
            title="全局外部代理黑白名单"
            trailing={
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  setDraft({
                    ...draft,
                    externalProxy: {
                      ...draft.externalProxy,
                      rules: [...draft.externalProxy.rules, createProjectHttpPermissionRuleDraft()],
                    },
                  })
                }
              >
                添加规则
              </Button>
            }
          >
            {draft.externalProxy.rules.length === 0 ? (
              <Text style={styles.empty}>暂无 HTTP 白名单，当前所有外部代理请求都会被拒绝。</Text>
            ) : (
              draft.externalProxy.rules.map((rule) => (
                <HttpRuleRow
                  key={rule.rowId}
                  rule={rule}
                  onChange={(next) =>
                    setDraft({
                      ...draft,
                      externalProxy: {
                        ...draft.externalProxy,
                        rules: draft.externalProxy.rules.map((entry) =>
                          entry.rowId === rule.rowId ? next : entry,
                        ),
                      },
                    })
                  }
                  onRemove={() =>
                    setDraft({
                      ...draft,
                      externalProxy: {
                        ...draft.externalProxy,
                        rules: draft.externalProxy.rules.filter(
                          (entry) => entry.rowId !== rule.rowId,
                        ),
                      },
                    })
                  }
                />
              ))
            )}
          </SettingsSection>
        ) : null}
        {externalProxyAvailable ? (
          <SecurityRequestHistorySection
            serverId={serverId}
            scope="global"
            kind="external_proxy"
            onAddRule={addHistoryRule}
          />
        ) : null}
        <ProjectToolAuditEditor
          title="全局工具调用审核"
          value={draft.toolAudit}
          commandMatchModesSupported={commandMatchModesSupported}
          onChange={(toolAudit) => setDraft({ ...draft, toolAudit })}
        />
        <SecurityRequestHistoryLinks onOpenHistory={openToolHistory} onOpenTypes={openToolTypes} />
        <SettingsSection title="保存">
          <View style={styles.saveRow}>
            <View style={styles.copy}>
              {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
              {notice ? <Text style={settingsStyles.rowHint}>{notice}</Text> : null}
            </View>
            <Button onPress={save} loading={saving} disabled={!connected || saving}>
              保存安全策略
            </Button>
          </View>
        </SettingsSection>
      </SettingsGroup>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  switchRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[4],
    justifyContent: "space-between",
    padding: theme.spacing[4],
  },
  copy: {
    flex: 1,
    gap: theme.spacing[1],
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[4],
  },
  saveRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[4],
    justifyContent: "space-between",
    padding: theme.spacing[4],
  },
}));
