import { useMemo } from "react";
import { Pressable, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function LarkTaskSelection({
  selected,
  disabled = false,
  onPress,
  label,
}: {
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  label: string;
}) {
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
      aria-checked={selected}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.checkbox,
        selected && styles.checkboxSelected,
        disabled && styles.checkboxDisabled,
      ]}
    >
      {selected ? <Text style={styles.checkmark}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  checkbox: {
    alignItems: "center",
    borderColor: theme.colors.foregroundExtraMuted,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    height: 16,
    justifyContent: "center",
    width: 16,
  },
  checkboxSelected: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  checkboxDisabled: {
    opacity: 0.5,
  },
  checkmark: {
    color: theme.colors.primaryForeground,
    fontSize: theme.fontSize.sm,
  },
}));
