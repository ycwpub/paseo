/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Preset and mode buttons update the current dialog draft. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import type { ProjectToolAuditRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import { buildToolCommandPresets } from "./security-tool-rule-dialog-model";

export interface SecurityToolRuleDialogProps {
  rule: ProjectToolAuditRuleDraft | null;
  error?: string | null;
  saving?: boolean;
  onClose(): void;
  onConfirm(rule: ProjectToolAuditRuleDraft): Promise<void> | void;
}

function normalizeProviders(value: string): string[] | undefined {
  const providers = value
    .split(",")
    .map((provider) => provider.trim())
    .filter(Boolean);
  return providers.length > 0 ? providers : undefined;
}

export function SecurityToolRuleDialog(props: SecurityToolRuleDialogProps) {
  const [draft, setDraft] = useState<ProjectToolAuditRuleDraft | null>(props.rule);
  const sourceCommand = props.rule?.parameters?.value ?? "";
  const presets = useMemo(() => buildToolCommandPresets(sourceCommand), [sourceCommand]);

  useEffect(() => {
    setDraft(props.rule);
  }, [props.rule]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: props.rule?.action === "deny" ? "加入工具调用黑名单" : "加入工具调用白名单",
    }),
    [props.rule?.action],
  );
  const confirm = useCallback(() => {
    if (!draft) return;
    const command = draft.parameters?.value.trim() ?? "";
    void props.onConfirm({
      ...draft,
      id: draft.id.trim(),
      providers: normalizeProviders(draft.providersText),
      tool: { type: "exact", value: draft.tool.value.trim() },
      parameters: command ? { type: "exact", value: command } : undefined,
      commandMatchMode: command ? (draft.commandMatchMode ?? "strict") : undefined,
    });
  }, [draft, props]);

  if (!draft) return null;
  const command = draft.parameters?.value ?? "";
  const confirmDisabled = !draft.id.trim() || !draft.tool.value.trim();
  const confirmLabel = draft.action === "deny" ? "加入黑名单" : "加入白名单";

  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={props.onClose}
      desktopMaxWidth={720}
      testID="security-tool-rule-dialog"
    >
      <View style={styles.content}>
        {props.error ? <Text style={styles.error}>{props.error}</Text> : null}
        <View style={styles.field}>
          <Text style={styles.label}>规则 ID</Text>
          <TextInput
            value={draft.id}
            onChangeText={(id) => setDraft({ ...draft, id })}
            accessibilityLabel="规则 ID"
            placeholder="规则 ID"
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>Provider</Text>
          <TextInput
            value={draft.providersText}
            onChangeText={(providersText) => setDraft({ ...draft, providersText })}
            accessibilityLabel="Provider"
            placeholder="traecli"
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>工具名称</Text>
          <TextInput
            value={draft.tool.value}
            onChangeText={(value) => setDraft({ ...draft, tool: { type: "exact", value } })}
            accessibilityLabel="工具名称"
            placeholder="Bash"
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>规则指令</Text>
          <Text style={styles.hint}>
            可选择程序、子命令或完整指令，也可以直接编辑。Trae CLI 的 Bash 包装不会写入规则指令。
          </Text>
          {presets.length > 0 ? (
            <View style={styles.presets}>
              {presets.map((preset) => (
                <Button
                  key={`${preset.label}:${preset.value}`}
                  size="sm"
                  variant={command === preset.value ? "default" : "outline"}
                  onPress={() =>
                    setDraft({
                      ...draft,
                      parameters: { type: "exact", value: preset.value },
                    })
                  }
                >
                  {preset.value}
                </Button>
              ))}
            </View>
          ) : null}
          <TextInput
            value={command}
            onChangeText={(value) =>
              setDraft({
                ...draft,
                parameters: value ? { type: "exact", value } : undefined,
              })
            }
            accessibilityLabel="规则指令"
            placeholder="例如 bytedcli api-test"
            multiline
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>匹配模式</Text>
          <View style={styles.modeButtons}>
            <Button
              size="sm"
              variant={(draft.commandMatchMode ?? "strict") === "strict" ? "default" : "outline"}
              onPress={() => setDraft({ ...draft, commandMatchMode: "strict" })}
            >
              严格模式
            </Button>
            <Button
              size="sm"
              variant={draft.commandMatchMode === "loose" ? "default" : "outline"}
              onPress={() => setDraft({ ...draft, commandMatchMode: "loose" })}
            >
              宽松模式
            </Button>
          </View>
          <Text style={styles.hint}>
            严格模式要求参数完全一致，但选项位置可调整；宽松模式允许实际指令包含额外参数。
          </Text>
        </View>
        <View style={styles.footer}>
          <Button variant="ghost" onPress={props.onClose}>
            取消
          </Button>
          <Button
            disabled={confirmDisabled || props.saving}
            loading={props.saving}
            onPress={confirm}
          >
            {confirmLabel}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    gap: theme.spacing[4],
  },
  field: {
    gap: theme.spacing[2],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  presets: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  modeButtons: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  footer: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
