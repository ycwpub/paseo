import type { RefObject } from "react";
import type { ScrollView } from "react-native";

// Metro selects the platform runtime; TypeScript needs this extensionless declaration.
export declare function useWorkspaceTabsWheelScroll(enabled: boolean): RefObject<ScrollView | null>;
