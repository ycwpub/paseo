/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Accessible resizing binds the current column width. */
import { useMemo, useRef } from "react";
import { PanResponder, View } from "react-native";
import { useWorkbenchStyles } from "./styles";

export function WorkbenchResizeHandle({
  value,
  min,
  max,
  scale = 1,
  onChange,
  label,
}: {
  value: number;
  min: number;
  max: number;
  scale?: number;
  onChange: (value: number) => void;
  label: string;
}) {
  const styles = useWorkbenchStyles();
  const start = useRef(value);
  const current = useRef({ value, min, max, scale, onChange });
  current.current = { value, min, max, scale, onChange };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          start.current = current.current.value;
        },
        onPanResponderMove: (_, gesture) => {
          const options = current.current;
          options.onChange(
            Math.max(
              options.min,
              Math.min(options.max, start.current + gesture.dx * options.scale),
            ),
          );
        },
      }),
    [],
  );
  return (
    <View
      {...responder.panHandlers}
      style={styles.resize}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      accessibilityValue={{ min, max, now: value }}
      onAccessibilityAction={(event) =>
        onChange(
          Math.max(
            min,
            Math.min(
              max,
              value + (event.nativeEvent.actionName === "increment" ? 20 : -20) * scale,
            ),
          ),
        )
      }
    />
  );
}
