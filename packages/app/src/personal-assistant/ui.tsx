/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Choice callbacks and selection state bind each option to a non-memoized control. */
import type { ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { confirmDialog } from "@/utils/confirm-dialog";
export { Text, Button };
export const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: {
    padding: theme.spacing[4],
    gap: theme.spacing[4],
    width: "100%",
    maxWidth: 1100,
    alignSelf: "center",
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  stack: { gap: theme.spacing[3] },
  card: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
  },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.base },
}));
export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SettingsSection title={title}>
      <View style={styles.stack}>{children}</View>
    </SettingsSection>
  );
}
export function Row({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}
export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}
export function Input({
  label,
  value,
  onChange,
  multiline = false,
  disabled = false,
  secret = false,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  multiline?: boolean;
  disabled?: boolean;
  secret?: boolean;
}) {
  return (
    <Field label={label}>
      <FormTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        editable={!disabled}
        secureTextEntry={secret}
      />
    </Field>
  );
}
export function Choices<T extends string>({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value: T;
  values: readonly (readonly [NoInfer<T>, string])[];
  onChange(value: T): void;
}) {
  return (
    <View style={styles.stack}>
      <Text style={styles.muted}>{label}</Text>
      <Row>
        {values.map(([id, text]) => (
          <Button
            key={id}
            variant={value === id ? "secondary" : "ghost"}
            accessibilityState={{ selected: value === id }}
            onPress={() => onChange(id)}
          >
            {text}
          </Button>
        ))}
      </Row>
    </View>
  );
}
export function Feedback({
  loading,
  busy,
  error,
  notice,
}: {
  loading?: boolean;
  busy?: boolean;
  error?: string;
  notice?: string;
}) {
  return (
    <>
      {busy && (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          正在执行操作…
        </Text>
      )}
      {loading && <Text style={styles.muted}>正在读取主机数据…</Text>}
      {error !== "" && error != null && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {notice !== "" && notice != null && (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          {notice}
        </Text>
      )}
    </>
  );
}
export function Empty({ count }: { count: number }) {
  return count === 0 ? <Text style={styles.muted}>暂无记录</Text> : null;
}
export async function confirmRemove(title: string, action: () => unknown) {
  if (
    await confirmDialog({
      title,
      message: "此操作会修改主机上的记录，请确认。",
      confirmLabel: "确认",
      cancelLabel: "取消",
      destructive: true,
    })
  )
    await action();
}
