/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Form controls edit the current HTTP rule draft. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import type { ProjectHttpPermissionRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import {
  buildHttpRuleDraft,
  httpRuleDialogFields,
  type HttpRuleDialogFields,
} from "./security-http-rule-dialog-model";

export interface SecurityHttpRuleDialogProps {
  rule: ProjectHttpPermissionRuleDraft | null;
  error?: string | null;
  saving?: boolean;
  onClose(): void;
  onConfirm(rule: ProjectHttpPermissionRuleDraft): Promise<void> | void;
}

export function SecurityHttpRuleDialog(props: SecurityHttpRuleDialogProps) {
  const [fields, setFields] = useState<HttpRuleDialogFields | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  useEffect(() => {
    setFields(props.rule ? httpRuleDialogFields(props.rule) : null);
    setValidationError(null);
  }, [props.rule]);
  const header = useMemo<SheetHeader>(
    () => ({ title: props.rule?.action === "deny" ? "加入外部代理黑名单" : "加入外部代理白名单" }),
    [props.rule?.action],
  );
  const confirm = useCallback(() => {
    if (!fields || !props.rule) return;
    try {
      const draft = buildHttpRuleDraft(props.rule, fields);
      setValidationError(null);
      void props.onConfirm(draft);
    } catch (error) {
      setValidationError(error instanceof Error ? error.message : String(error));
    }
  }, [fields, props]);
  if (!fields || !props.rule) return null;
  const connect =
    props.rule.methods?.[0]?.toUpperCase() === "CONNECT" ||
    fields.method.trim().toUpperCase() === "CONNECT";
  const error = validationError ?? props.error;
  const pathScopeLabel = props.rule.path?.type === "prefix" ? "路径前缀" : "路径及子路径";
  let scopeHint =
    "路径及子路径按路径段匹配，例如 /v1 包含 /v1/orders，但不包含 /v10。HTTP 方法留空表示全部方法；整个主机不限制方法和路径。";
  if (connect) {
    scopeHint = "HTTPS CONNECT 仅能看到主机和端口，无法匹配加密后的方法和路径。";
  } else if (props.rule.path?.type === "prefix") {
    scopeHint =
      "当前请求匹配完整路径；已有路径前缀规则按字符串前缀匹配。HTTP 方法留空表示全部方法；整个主机不限制方法和路径。";
  }
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={props.onClose}
      desktopMaxWidth={720}
      testID="security-http-rule-dialog"
    >
      <View style={styles.content}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.field}>
          <Text style={styles.label}>规则 ID</Text>
          <FormTextInput
            value={fields.id}
            onChangeText={(id) => setFields({ ...fields, id })}
            accessibilityLabel="规则 ID"
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>匹配范围</Text>
          <View style={styles.buttons}>
            <Button
              size="sm"
              variant={fields.scope === "exact" ? "default" : "outline"}
              disabled={connect}
              onPress={() => setFields({ ...fields, scope: "exact" })}
            >
              当前请求
            </Button>
            <Button
              size="sm"
              variant={fields.scope === "prefix" ? "default" : "outline"}
              disabled={connect}
              onPress={() =>
                setFields({
                  ...fields,
                  scope: "prefix",
                  path:
                    fields.scope === "prefix"
                      ? fields.path
                      : fields.path.slice(0, fields.path.lastIndexOf("/") + 1) || "/",
                })
              }
            >
              {pathScopeLabel}
            </Button>
            <Button
              size="sm"
              variant={fields.scope === "host" ? "default" : "outline"}
              onPress={() => setFields({ ...fields, scope: "host" })}
            >
              整个主机
            </Button>
          </View>
          <Text style={styles.hint}>{scopeHint}</Text>
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>协议</Text>
          <View style={styles.buttons}>
            {(["http", "https"] as const).map((protocol) => (
              <Button
                key={protocol}
                size="sm"
                variant={fields.protocol === protocol ? "default" : "outline"}
                onPress={() => setFields({ ...fields, protocol })}
              >
                {protocol.toUpperCase()}
              </Button>
            ))}
          </View>
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>主机</Text>
          <FormTextInput
            value={fields.host}
            onChangeText={(host) => setFields({ ...fields, host })}
            accessibilityLabel="主机"
            placeholder="api.example.com"
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>端口</Text>
          <FormTextInput
            value={fields.port}
            onChangeText={(port) => setFields({ ...fields, port })}
            accessibilityLabel="端口"
            keyboardType="number-pad"
          />
        </View>
        {fields.scope !== "host" ? (
          <>
            <View style={styles.field}>
              <Text style={styles.label}>HTTP 方法（留空匹配全部）</Text>
              <FormTextInput
                value={fields.method}
                onChangeText={(method) => setFields({ ...fields, method })}
                accessibilityLabel="HTTP 方法"
                placeholder="全部方法"
              />
            </View>
            <View style={styles.field}>
              <Text style={styles.label}>
                {fields.scope === "prefix" ? pathScopeLabel : "请求路径"}
              </Text>
              <FormTextInput
                value={fields.path}
                onChangeText={(path) => setFields({ ...fields, path })}
                accessibilityLabel="请求路径"
                placeholder="/v1/"
              />
            </View>
          </>
        ) : null}
        <Text style={styles.hint}>确认后加入配置草稿，返回安全设置保存后生效。</Text>
        <View style={styles.footer}>
          <Button variant="ghost" disabled={props.saving} onPress={props.onClose}>
            取消
          </Button>
          <Button disabled={props.saving} loading={props.saving} onPress={confirm}>
            {props.rule.action === "deny" ? "加入黑名单" : "加入白名单"}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4] },
  field: { gap: theme.spacing[2] },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
