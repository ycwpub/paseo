import { createElement, type ComponentType } from "react";
import { lightTheme, type Theme } from "../src/styles/theme";

export { StyleSheet, useUnistyles, UnistylesRuntime } from "./lark-group-processor-unistyles";

export function withUnistyles<Props extends object>(
  component: ComponentType<Props>,
  mapping?: (theme: Theme) => Partial<Props>,
): ComponentType<Props> {
  if (!mapping) return component;
  return function ThemedComponent(props: Props) {
    return createElement(component, { ...mapping(lightTheme), ...props });
  };
}
