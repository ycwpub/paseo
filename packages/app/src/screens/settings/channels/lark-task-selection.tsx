import { useMemo } from "react";
import { Text } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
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
    <PressHighlight
      highlightStyle={styles.pressHighlight}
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
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  pressHighlight: { backgroundColor: theme.colors.interactionHighlight },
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
