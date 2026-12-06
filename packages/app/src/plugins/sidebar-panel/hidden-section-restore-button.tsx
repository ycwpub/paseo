import { Blocks } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import type { Theme } from "@/styles/theme";
import { usePluginSidebarVisibilityStore } from "./visibility-store";

const ThemedBlocks = withUnistyles(Blocks);
const iconColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function HiddenPluginSidebarRestoreButton() {
  const hidden = usePluginSidebarVisibilityStore((state) => state.hidden);
  const show = usePluginSidebarVisibilityStore((state) => state.show);

  if (!hidden) return null;

  return (
    <ToolbarButton
      label="显示插件区域"
      onPress={show}
      tooltipSide="top"
      testID="sidebar-show-hidden-plugins"
    >
      <ThemedBlocks size={16} uniProps={iconColorMapping} />
    </ToolbarButton>
  );
}
