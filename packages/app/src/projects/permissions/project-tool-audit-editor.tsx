/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- Each row edits its own Project audit draft. */
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import { SettingsSection } from "@/screens/settings/settings-section";
import {
  createProjectToolAuditRuleDraft,
  type ProjectToolAuditDraft,
  type ProjectToolAuditRuleDraft,
} from "./project-call-permissions-model";
import { ProjectToolAuditRuleTester } from "./project-tool-audit-rule-tester";

interface ProjectToolAuditEditorProps {
  value: ProjectToolAuditDraft;
  onChange(value: ProjectToolAuditDraft): void;
  title?: string;
  commandMatchModesSupported?: boolean;
}

function ChoiceButtons<T extends string>(props: {
  value: T;
  choices: Array<{ value: T; label: string }>;
  onChange(value: T): void;
}) {
  return (
    <View style={styles.choiceRow}>
      {props.choices.map((choice) => (
        <Button
          key={choice.value}
          size="sm"
          variant={props.value === choice.value ? "default" : "outline"}
          onPress={() => props.onChange(choice.value)}
        >
          {choice.label}
        </Button>
      ))}
    </View>
  );
}

function ToolAuditRuleRow(props: {
  rule: ProjectToolAuditRuleDraft;
  onChange(rule: ProjectToolAuditRuleDraft): void;
  onRemove(): void;
  commandMatchModesSupported: boolean;
}) {
  const { rule, onChange } = props;
  return (
    <View style={styles.ruleCard}>
      <View style={styles.row}>
        <TextInput
          value={rule.id}
          onChangeText={(id) => onChange({ ...rule, id })}
          placeholder="规则 ID"
          accessibilityLabel="工具审核规则 ID"
          style={styles.flexInput}
        />
        <ChoiceButtons
          value={rule.action}
          choices={[
            { value: "allow", label: "白名单" },
            { value: "deny", label: "黑名单" },
          ]}
          onChange={(action) => onChange({ ...rule, action })}
        />
        <Button size="sm" variant="ghost" onPress={props.onRemove}>
          删除
        </Button>
      </View>
      <TextInput
        value={rule.providersText}
        onChangeText={(providersText) => onChange({ ...rule, providersText })}
        placeholder="Provider，逗号分隔；留空表示全部（codex、claude、traecli）"
        accessibilityLabel="工具审核 Provider"
      />
      <ChoiceButtons
        value={rule.tool.type}
        choices={[
          { value: "exact", label: "精确" },
          { value: "prefix", label: "前缀" },
          { value: "glob", label: "Glob" },
          { value: "regex", label: "正则" },
        ]}
        onChange={(type) => onChange({ ...rule, tool: { ...rule.tool, type } })}
      />
      <TextInput
        value={rule.tool.value}
        onChangeText={(toolName) => onChange({ ...rule, tool: { ...rule.tool, value: toolName } })}
        placeholder="工具名，例如 exec_command、Bash、Read"
        accessibilityLabel="工具名匹配值"
      />
      <TextInput
        value={rule.parameters?.value ?? ""}
        onChangeText={(value) =>
          onChange({
            ...rule,
            parameters: value ? { type: rule.parameters?.type ?? "exact", value } : undefined,
            commandMatchMode:
              value &&
              props.commandMatchModesSupported &&
              (rule.parameters?.type === undefined ||
                rule.parameters.type === "exact" ||
                rule.parameters.type === "prefix")
                ? (rule.commandMatchMode ?? "strict")
                : undefined,
          })
        }
        placeholder="参数匹配值，例如 git status；留空表示全部参数"
        accessibilityLabel="工具参数匹配值"
      />
      {props.commandMatchModesSupported &&
      rule.parameters?.value &&
      (rule.parameters.type === "exact" || rule.parameters.type === "prefix") ? (
        <>
          <ChoiceButtons
            value={rule.commandMatchMode ?? "strict"}
            choices={[
              { value: "strict", label: "严格模式" },
              { value: "loose", label: "宽松模式" },
            ]}
            onChange={(commandMatchMode) => onChange({ ...rule, commandMatchMode })}
          />
          <Text style={styles.hint}>
            严格模式要求参数完全一致但允许调整选项位置；宽松模式允许实际指令包含额外参数。
          </Text>
        </>
      ) : null}
    </View>
  );
}

export function ProjectToolAuditEditor({
  value,
  onChange,
  title = "工具调用审核",
  commandMatchModesSupported = false,
}: ProjectToolAuditEditorProps) {
  return (
    <>
      <SettingsSection title={title} flush>
        <View style={styles.switchRow}>
          <View style={styles.copy}>
            <Text style={styles.label}>调用工具前审核</Text>
            <Text style={styles.hint}>
              对 Codex、Claude 和 Trae CLI 生效。黑名单优先；Hook 异常、超时或非法输出时拒绝调用。
            </Text>
          </View>
          <Switch
            value={value.enabled}
            onValueChange={(enabled) => onChange({ ...value, configured: true, enabled })}
            accessibilityLabel="启用工具调用审核"
            testID="project-tool-audit-enabled"
          />
        </View>
      </SettingsSection>
      {value.enabled ? (
        <>
          <SettingsSection title="审核 Hook">
            <View style={styles.fields}>
              <TextInput
                value={value.hookCommand}
                onChangeText={(hookCommand) =>
                  onChange({ ...value, configured: true, hookCommand })
                }
                placeholder="可执行文件，例如 /usr/local/bin/paseo-tool-review"
                accessibilityLabel="工具审核 Hook 命令"
              />
              <TextInput
                value={value.hookArgs}
                onChangeText={(hookArgs) => onChange({ ...value, configured: true, hookArgs })}
                placeholder={"参数，每行一个\n--mode\nstrict"}
                accessibilityLabel="工具审核 Hook 参数"
                multiline
              />
              <TextInput
                value={value.hookTimeoutMs}
                onChangeText={(hookTimeoutMs) =>
                  onChange({ ...value, configured: true, hookTimeoutMs })
                }
                placeholder="超时毫秒（100～30000）"
                accessibilityLabel="工具审核 Hook 超时"
                keyboardType="number-pad"
              />
              <Alert
                variant="warning"
                title="Hook 输出协议"
                description='从 stdin 读取 JSON；stdout 只能返回 {"allow":true} 或 {"allow":false,"reason":"原因"}。'
              />
            </View>
          </SettingsSection>
          <SettingsSection
            title="工具黑白名单"
            trailing={
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  onChange({
                    ...value,
                    configured: true,
                    rules: [...value.rules, createProjectToolAuditRuleDraft()],
                  })
                }
              >
                添加规则
              </Button>
            }
            flush
          >
            {value.rules.length === 0 ? (
              <Text style={styles.empty}>暂无工具白名单，当前所有工具调用都会被拒绝</Text>
            ) : (
              value.rules.map((rule) => (
                <ToolAuditRuleRow
                  key={rule.rowId}
                  rule={rule}
                  commandMatchModesSupported={commandMatchModesSupported}
                  onChange={(next) =>
                    onChange({
                      ...value,
                      configured: true,
                      rules: value.rules.map((entry) =>
                        entry.rowId === rule.rowId ? next : entry,
                      ),
                    })
                  }
                  onRemove={() =>
                    onChange({
                      ...value,
                      configured: true,
                      rules: value.rules.filter((entry) => entry.rowId !== rule.rowId),
                    })
                  }
                />
              ))
            )}
          </SettingsSection>
          <SettingsSection title="测试工具黑白名单">
            {commandMatchModesSupported ? (
              <ProjectToolAuditRuleTester value={value} />
            ) : (
              <Alert
                variant="warning"
                title="当前 Host 不支持规则测试"
                description="请升级 Host 后再测试严格/宽松工具指令规则。"
              />
            )}
          </SettingsSection>
        </>
      ) : null}
    </>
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
  copy: {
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
  fields: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  flexInput: {
    flex: 1,
    minWidth: 180,
  },
  ruleCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[4],
  },
}));
