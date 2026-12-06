import React, { type ComponentType, type ReactNode } from "react";
import { Text, View } from "react-native";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ArrowLeft } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";

interface SettingsDetailNavigationHeaderProps {
  title: string;
  Icon: ComponentType<{ size: number; color: string }>;
  iconColor: string;
  titleAccessory?: ReactNode;
  onBack: () => void;
}

/**
 * Canonical header for secondary and tertiary settings pages:
 * a plain back affordance, the page icon, and the current page title.
 */
export function SettingsDetailNavigationHeader({
  title,
  Icon,
  iconColor,
  titleAccessory,
  onBack,
}: SettingsDetailNavigationHeaderProps) {
  return (
    <View style={styles.container} testID="settings-detail-navigation-header">
      <ToolbarButton label="返回" onPress={onBack} testID="settings-detail-back">
        <ArrowLeft size={18} color={iconColor} />
      </ToolbarButton>
      <View style={styles.pageIcon} testID="settings-detail-page-icon">
        <Icon size={18} color={iconColor} />
      </View>
      <Text style={styles.title} numberOfLines={1} testID="settings-detail-header-title">
        {title}
      </Text>
      {titleAccessory}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  pageIcon: {
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    fontWeight: {
      xs: "400",
      md: "300",
    },
    color: theme.colors.foreground,
  },
}));
