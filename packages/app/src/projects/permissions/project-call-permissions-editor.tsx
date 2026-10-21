/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- Dynamic permission rule rows bind edits and actions to their current draft values. */
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SecurityRequestType } from "@getpaseo/protocol/messages";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import { SettingsGroup } from "@/screens/settings/settings-group";
import { SettingsSection } from "@/screens/settings/settings-section";
import {
  createProjectHttpPermissionRuleDraft,
  type ProjectCallPermissionsDraft,
  type ProjectHttpPermissionRuleDraft,
} from "./project-call-permissions-model";
import { ProjectToolAuditEditor } from "./project-tool-audit-editor";
import {
  createHttpRuleFromHistory,
  createToolRuleFromHistory,
  hasEquivalentHttpHistoryRule,
  hasEquivalentToolHistoryRule,
} from "@/screens/settings/security/security-request-history-model";
import { SecurityRequestHistorySection } from "@/screens/settings/security/security-request-history-section";

export interface ProjectCallPermissionsEditorProps {
  value: ProjectCallPermissionsDraft;
  serverId: string;
  projectId: string;
  onChange(value: ProjectCallPermissionsDraft): void;
  httpRulesEditable: boolean;
  httpRulesDisabledReason: string | null;
  httpHistoryVisible?: boolean;
}

function ChoiceButtons<T extends string>({
  value,
  choices,
  onChange,
  disabled = false,
}: {
  value: T;
  choices: Array<{ value: T; label: string }>;
  onChange(value: T): void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.choiceRow}>
      {choices.map((choice) => (
        <Button
          key={choice.value}
          size="sm"
          variant={value === choice.value ? "default" : "outline"}
          onPress={() => onChange(choice.value)}
          disabled={disabled}
        >
          {choice.label}
        </Button>
      ))}
    </View>
  );
}

function RuleHeader({
  id,
  action,
  onIdChange,
  onActionChange,
  onRemove,
  disabled = false,
}: {
  id: string;
  action: "allow" | "deny";
  onIdChange(value: string): void;
  onActionChange(value: "allow" | "deny"): void;
  onRemove(): void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.ruleHeader}>
      <TextInput
        value={id}
        onChangeText={onIdChange}
        placeholder="规则 ID"
        accessibilityLabel="规则 ID"
        style={styles.flexInput}
        editable={!disabled}
      />
      <ChoiceButtons
        value={action}
        choices={[
          { value: "allow", label: "白名单" },
          { value: "deny", label: "黑名单" },
        ]}
        onChange={onActionChange}
        disabled={disabled}
      />
      <Button size="sm" variant="ghost" onPress={onRemove} disabled={disabled}>
        删除
      </Button>
    </View>
  );
}

export function HttpRuleRow({
  rule,
  onChange,
  onRemove,
  disabled = false,
}: {
  rule: ProjectHttpPermissionRuleDraft;
  onChange(rule: ProjectHttpPermissionRuleDraft): void;
  onRemove(): void;
  disabled?: boolean;
}) {
  const host = rule.hosts?.[0] ?? { type: "exact" as const, value: "" };
  const path = rule.path ?? { type: "prefix" as const, value: "/" };
  return (
    <View style={styles.ruleCard}>
      <RuleHeader
        id={rule.id}
        action={rule.action}
        onIdChange={(id) => onChange({ ...rule, id })}
        onActionChange={(action) => onChange({ ...rule, action })}
        onRemove={onRemove}
        disabled={disabled}
      />
      <View style={styles.httpFields}>
        <TextInput
          value={host.value}
          onChangeText={(value) => onChange({ ...rule, hosts: [{ ...host, value }] })}
          placeholder="主机，例如 api.example.com"
          accessibilityLabel="HTTP 主机"
          style={styles.flexInput}
          editable={!disabled}
        />
        <TextInput
          value={rule.methods?.[0] ?? ""}
          onChangeText={(method) => onChange({ ...rule, methods: method ? [method] : [] })}
          placeholder="GET"
          accessibilityLabel="HTTP 方法"
          style={styles.methodInput}
          editable={!disabled}
        />
        <TextInput
          value={path.value}
          onChangeText={(value) => onChange({ ...rule, path: { ...path, value } })}
          placeholder="/api/"
          accessibilityLabel="HTTP 路径"
          style={styles.flexInput}
          editable={!disabled}
        />
      </View>
      <Text style={styles.hint}>
        主机和路径默认分别使用精确、前缀匹配；高级 glob/正则规则可直接编辑 Project 配置。
      </Text>
    </View>
  );
}

export function ProjectCallPermissionsEditor({
  value,
  serverId,
  projectId,
  onChange,
  httpRulesEditable,
  httpRulesDisabledReason,
  httpHistoryVisible = httpRulesEditable,
}: ProjectCallPermissionsEditorProps) {
  const setEnabled = (enabled: boolean) => {
    onChange({
      ...value,
      configured: true,
      externalProxy: { ...value.externalProxy, configured: true, enabled },
    });
  };
  const addHistoryRule = (action: "allow" | "deny", requestType: SecurityRequestType) => {
    const id = `history-${requestType.kind}-${action}-${Date.now().toString(36)}`;
    if (requestType.kind === "http") {
      if (hasEquivalentHttpHistoryRule(value.externalProxy.rules, requestType, action)) {
        throw new Error(action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中");
      }
      onChange({
        ...value,
        configured: true,
        externalProxy: {
          ...value.externalProxy,
          configured: true,
          rules: [...value.externalProxy.rules, createHttpRuleFromHistory(requestType, action, id)],
        },
      });
      return;
    }
    if (hasEquivalentToolHistoryRule(value.toolAudit.rules, requestType, action)) {
      throw new Error(action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中");
    }
    onChange({
      ...value,
      configured: true,
      toolAudit: {
        ...value.toolAudit,
        configured: true,
        rules: [...value.toolAudit.rules, createToolRuleFromHistory(requestType, action, id)],
      },
    });
  };

  return (
    <SettingsGroup
      title="安全"
      info="配置该 Project 的外部代理和工具调用审核。关闭任一功能时，对应层不拦截。"
      testID="project-call-permissions-group"
    >
      <SettingsSection title="外部代理" flush>
        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.label}>Project 外部代理</Text>
            <Text style={styles.hint}>
              仅 Debian 或 VE Linux Host 生效。关闭时该 Project
              层不拦截；黑名单优先，存在白名单时必须命中。
            </Text>
          </View>
          <Switch
            value={value.externalProxy.enabled}
            onValueChange={setEnabled}
            disabled={!httpRulesEditable}
            accessibilityLabel="启用 Project 外部代理"
            testID="project-call-permissions-enabled"
          />
        </View>
      </SettingsSection>

      {!httpRulesEditable ? (
        <SettingsSection title="外部代理状态">
          <Alert
            variant="warning"
            title="Project 外部代理当前不可用"
            description={httpRulesDisabledReason ?? "Host 未开启全局外部代理。"}
          />
        </SettingsSection>
      ) : null}

      {value.externalProxy.enabled ? (
        <SettingsSection
          title="Project 外部代理黑白名单"
          trailing={
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                onChange({
                  ...value,
                  externalProxy: {
                    ...value.externalProxy,
                    rules: [...value.externalProxy.rules, createProjectHttpPermissionRuleDraft()],
                  },
                })
              }
            >
              添加规则
            </Button>
          }
          flush
        >
          <View style={!httpRulesEditable ? styles.disabledRules : undefined}>
            {value.externalProxy.rules.length === 0 ? (
              <Text style={styles.empty}>暂无 HTTP 白名单，当前所有请求都会被拒绝</Text>
            ) : (
              value.externalProxy.rules.map((rule) => (
                <HttpRuleRow
                  key={rule.rowId}
                  rule={rule}
                  disabled={!httpRulesEditable}
                  onChange={(next) =>
                    onChange({
                      ...value,
                      externalProxy: {
                        ...value.externalProxy,
                        rules: value.externalProxy.rules.map((entry) =>
                          entry.rowId === rule.rowId ? next : entry,
                        ),
                      },
                    })
                  }
                  onRemove={() =>
                    onChange({
                      ...value,
                      externalProxy: {
                        ...value.externalProxy,
                        rules: value.externalProxy.rules.filter(
                          (entry) => entry.rowId !== rule.rowId,
                        ),
                      },
                    })
                  }
                />
              ))
            )}
          </View>
        </SettingsSection>
      ) : null}
      {httpHistoryVisible ? (
        <SecurityRequestHistorySection
          serverId={serverId}
          projectId={projectId}
          scope="project"
          kind="external_proxy"
          onAddRule={addHistoryRule}
        />
      ) : null}
      <ProjectToolAuditEditor
        value={value.toolAudit}
        onChange={(toolAudit) =>
          onChange({
            ...value,
            configured: true,
            toolAudit,
          })
        }
      />
      <SecurityRequestHistorySection
        serverId={serverId}
        projectId={projectId}
        scope="project"
        kind="tool_audit"
        onAddRule={addHistoryRule}
      />
    </SettingsGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[4],
    padding: theme.spacing[4],
  },
  switchCopy: {
    flex: 1,
    gap: theme.spacing[1],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
  },
  ruleCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  ruleHeader: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  httpFields: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  flexInput: {
    flex: 1,
    minWidth: 180,
  },
  methodInput: {
    width: 90,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[4],
  },
  disabledRules: {
    opacity: theme.opacity[50],
  },
}));
