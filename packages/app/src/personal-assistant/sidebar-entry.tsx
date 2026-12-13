import { useCallback } from "react";
import { router, usePathname } from "expo-router";
import { Bot } from "lucide-react-native";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { useHosts } from "@/runtime/host-runtime";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";

export function SidebarPersonaRow({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const pathname = usePathname();
  const selection = useActiveWorkspaceSelection();
  const hosts = useHosts();
  const serverId =
    pathname.match(/^\/h\/([^/]+)/)?.[1] ?? selection?.serverId ?? hosts[0]?.serverId;
  const navigate = useCallback(() => {
    if (!serverId) return;
    onBeforeNavigate?.();
    router.push({ pathname: "/h/[serverId]/persona", params: { serverId } });
  }, [onBeforeNavigate, serverId]);
  if (!serverId) return null;
  return (
    <SidebarHeaderRow
      icon={Bot}
      label="个人助手"
      variant="compact"
      testID="sidebar-persona"
      isActive={pathname.includes("/persona")}
      onPress={navigate}
    />
  );
}
