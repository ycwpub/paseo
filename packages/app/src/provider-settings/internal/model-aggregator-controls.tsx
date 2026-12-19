import { useCallback } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { AggregatorStyles } from "./model-aggregator-host";

export interface TextFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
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
