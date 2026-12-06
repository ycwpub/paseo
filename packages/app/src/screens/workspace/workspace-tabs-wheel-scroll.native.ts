import { useRef, type RefObject } from "react";
import type { ScrollView } from "react-native";

/** Native tab strips keep their platform scrolling. */
export function useWorkspaceTabsWheelScroll(_enabled: boolean): RefObject<ScrollView | null> {
  return useRef<ScrollView>(null);
}
