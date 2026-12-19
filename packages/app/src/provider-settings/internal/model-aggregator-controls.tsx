import { useCallback } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { AggregatorSourceType } from "@getpaseo/protocol/model-aggregator";
import type { AggregatorStyles } from "./model-aggregator-host";

export interface TextFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  onBlur?: () => void;
  testID?: string;
  secure?: boolean;
  multiline?: boolean;
  placeholder?: string;
  keyboardType?: "default" | "numeric";
}

export function TextField({
  label,
  value,
  onChangeText,
  onBlur,
  testID,
  secure = false,
  multiline = false,
  placeholder,
  keyboardType,
}: TextFieldProps) {
  const handleChange = useCallback((text: string) => onChangeText(text), [onChangeText]);
  return (
    <Field label={label}>
      <FormTextInput
        value={value}
        onChangeText={handleChange}
        onBlur={onBlur}
        secureTextEntry={secure}
        multiline={multiline}
        placeholder={placeholder}
        keyboardType={keyboardType}
        testID={testID}
      />
    </Field>
  );
}

export function ChoiceButton({
  active,
  onPress,
  children,
  testID,
}: {
  active: boolean;
  onPress: () => void;
  children: string;
  testID?: string;
}) {
  return (
    <Button size="sm" variant={active ? "default" : "outline"} onPress={onPress} testID={testID}>
      {children}
    </Button>
  );
}

export function sourceTypeLabel(sourceType: AggregatorSourceType): string {
  if (sourceType === "ferry") return "Ferry 源";
  if (sourceType === "ark") return "方舟源";
  return "自定义三方源";
}

function sourceTypeContainerStyle(sourceType: AggregatorSourceType, styles: AggregatorStyles) {
  if (sourceType === "ferry") return styles.badgeOk;
  if (sourceType === "ark") return styles.badgeBad;
  return styles.badgeNeutral;
}

function sourceTypeTextStyle(sourceType: AggregatorSourceType, styles: AggregatorStyles) {
  if (sourceType === "ferry") return styles.badgeTextOk;
  if (sourceType === "ark") return styles.badgeTextBad;
  return styles.badgeTextNeutral;
}

export function SourceTypeBadge({
  sourceType,
  styles,
}: {
  sourceType: AggregatorSourceType;
  styles: AggregatorStyles;
}) {
  return (
    <View style={[styles.badge, sourceTypeContainerStyle(sourceType, styles)]}>
      <Text style={[styles.badgeText, sourceTypeTextStyle(sourceType, styles)]}>
        {sourceTypeLabel(sourceType)}
      </Text>
    </View>
  );
}

export function StatusBadge({
  ok,
  okText,
  badText,
  styles,
}: {
  ok: boolean;
  okText: string;
  badText: string;
  styles: AggregatorStyles;
}) {
  return (
    <View style={[styles.badge, ok ? styles.badgeOk : styles.badgeBad]}>
      <Text style={[styles.badgeText, ok ? styles.badgeTextOk : styles.badgeTextBad]}>
        {ok ? okText : badText}
      </Text>
    </View>
  );
}
