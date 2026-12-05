/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- Security rule rows bind edits to their draft identity. */
import { useCallback, useEffect, useState } from "react";
import type { ProjectHttpsControlLevel } from "@getpaseo/protocol/messages";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { createProjectHttpPermissionRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import { HttpRuleRow } from "@/projects/permissions/project-call-permissions-editor";
import { ProjectToolAuditEditor } from "@/projects/permissions/project-tool-audit-editor";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type {
  ProjectHttpPermissionRuleDraft,
  ProjectToolAuditRuleDraft,
} from "@/projects/permissions/project-call-permissions-model";
import { SettingsGroup } from "@/components/settings/headings/settings-group";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import {
  globalSecurityConfigToDraft,
  globalSecurityDraftToPatch,
  type GlobalSecurityPolicyDraft,
} from "./global-security-policy-model";
import { hasEquivalentHttpRule, hasEquivalentToolRule } from "./security-request-history-model";
import { SecurityRequestHistoryLinks } from "./security-request-history-links";
import { SecurityRequestHistoryPage } from "./security-request-history-page";
import { SecurityRequestTypesPage } from "./security-request-types-page";
import { ExternalProxyRequestTypesPage } from "./external-proxy-request-types-page";
import { NetworkIsolationCard } from "./network-isolation-card";
import { useHelperInstall } from "./use-helper-install";

function HttpsControlLevelRow(props: {
  level: ProjectHttpsControlLevel;
  disabled: boolean;
  onChange(level: ProjectHttpsControlLevel): void;
}) {
  const strong = props.level === "strong";
  return (
    <View style={styles.switchRow}>
      <View style={styles.copy}>
        <Text style={settingsStyles.rowTitle}>HTTPS 管控级别：{strong ? "强管控" : "弱管控"}</Text>
        <Text style={settingsStyles.rowHint}>
          弱管控（默认）：解密失败时，重连只按域名和端口检查。强管控：解密失败直接中断连接。两种级别都记录失败。
        </Text>
      </View>
      <Switch
        value={strong}
        disabled={props.disabled}
        onValueChange={(enabled) => props.onChange(enabled ? "strong" : "weak")}
        accessibilityLabel="启用 HTTPS 强管控"
        testID="host-security-https-control-level"
      />
    </View>
  );
}

function ExternalProxyPolicyDescription({ available }: { available: boolean }) {
  return (
    <>
      <Text style={settingsStyles.rowHint}>
        {available
          ? "关闭时仍记录新启动任务中遵循代理配置的请求，不拦截。开启后黑名单优先，未命中白名单的请求会被拦截。"
          : "关闭时仍可采集遵循代理配置的请求。开启黑白名单需要支持网络隔离的 Host。"}
      </Text>
      {available ? (
        <Text style={settingsStyles.rowHint}>
          开启后，外部浏览器自动化和代发工具会停用。Agent 仍可使用当前项目的受管 Paseo 浏览器。 已有
          Agent 会话将结束，仅支持受管模式的 provider 可重新启动会话。
        </Text>
      ) : null}
    </>
  );
}

export function HostSecurityPage({ serverId }: { serverId: string }) {
  const connected = useHostRuntimeIsConnected(serverId);
  const helperInstall = useHelperInstall(serverId);
  const externalProxyAvailable = useHostFeature(serverId, "projectExternalProxy");
  const httpsPathCaptureAvailable = useHostFeature(serverId, "projectHttpsPathCapture");
  const httpsControlLevelAvailable = useHostFeature(serverId, "projectHttpsControlLevel");
  const securityHistoryFeature = useHostFeature(serverId, "securityRequestHistory");
  const commandMatchModesSupported = useHostFeature(serverId, "toolCommandMatchModes");
  const { config, isLoading, patchConfig } = useDaemonConfig(serverId);
  const [draft, setDraft] = useState<GlobalSecurityPolicyDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [securityRequestPage, setSecurityRequestPage] = useState<
    "history" | "types" | "proxy-history" | "proxy-types" | null
  >(null);

  useEffect(() => {
    if (config) setDraft(globalSecurityConfigToDraft(config));
  }, [config]);

  const save = useCallback(async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await patchConfig(
        globalSecurityDraftToPatch(draft, httpsPathCaptureAvailable, httpsControlLevelAvailable),
      );
      setNotice("安全策略已保存");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  }, [draft, httpsPathCaptureAvailable, httpsControlLevelAvailable, patchConfig]);

  const addEditedHttpRule = useCallback(
    (rule: ProjectHttpPermissionRuleDraft) => {
      if (!draft) return;
      if (hasEquivalentHttpRule(draft.externalProxy.rules, rule)) {
        throw new Error(
          rule.action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中",
        );
      }
      setDraft({
        ...draft,
        externalProxy: {
          ...draft.externalProxy,
          rules: [...draft.externalProxy.rules, rule],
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
  const openProxyHistory = useCallback(() => setSecurityRequestPage("proxy-history"), []);
  const openProxyTypes = useCallback(() => setSecurityRequestPage("proxy-types"), []);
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
  if (securityRequestPage === "proxy-history") {
    return (
      <SecurityRequestHistoryPage
        serverId={serverId}
        scope="global"
        kind="external_proxy"
        onBack={closeSecurityRequestPage}
      />
    );
  }
  if (securityRequestPage === "proxy-types") {
    return (
      <ExternalProxyRequestTypesPage
        serverId={serverId}
        scope="global"
        onBack={closeSecurityRequestPage}
        onAddRule={addEditedHttpRule}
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
              <Text style={settingsStyles.rowTitle}>启用外部代理黑白名单</Text>
              <ExternalProxyPolicyDescription available={externalProxyAvailable} />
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
              accessibilityLabel="启用全局外部代理黑白名单"
              testID="host-security-external-proxy-enabled"
            />
          </View>
          {httpsControlLevelAvailable ? (
            <HttpsControlLevelRow
              level={draft.externalProxy.httpsControlLevel}
              disabled={!connected || saving}
              onChange={(httpsControlLevel) =>
                setDraft({ ...draft, externalProxy: { ...draft.externalProxy, httpsControlLevel } })
              }
            />
          ) : null}
          {httpsPathCaptureAvailable ? (
            <View style={styles.switchRow}>
              <View style={styles.copy}>
                <Text style={settingsStyles.rowTitle}>采集 HTTPS 路径</Text>
                <Text style={settingsStyles.rowHint}>
                  开启后记录经代理的 HTTPS 路径和请求内容。无需开启黑白名单；保存后请重启已有任务。
                </Text>
              </View>
              <Switch
                value={draft.externalProxy.captureHttpsPaths}
                disabled={!connected || saving}
                onValueChange={(captureHttpsPaths) =>
                  setDraft({
                    ...draft,
                    externalProxy: { ...draft.externalProxy, captureHttpsPaths },
                  })
                }
                accessibilityLabel="采集 HTTPS 路径"
                testID="host-security-https-path-capture"
              />
            </View>
          ) : null}
          <NetworkIsolationCard serverId={serverId} controller={helperInstall} />
        </SettingsSection>
        {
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
              <Text style={styles.empty}>暂无规则。开启后，空白名单会拦截所有请求。</Text>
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
        }
        {securityHistoryFeature ? (
          <SecurityRequestHistoryLinks
            kind="external_proxy"
            onOpenHistory={openProxyHistory}
            onOpenTypes={openProxyTypes}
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
