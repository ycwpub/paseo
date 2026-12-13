import { useCallback, useMemo } from "react";
import { ScrollView, View, Text, Pressable } from "react-native";
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { CompanionPanel } from "./client/companion.js";
import { BoardsPanel } from "./client/boards.js";
import { RouterPanel } from "./client/router.js";
import { NotificationsPanel, contributeNotificationPresence } from "./client/notifications.js";
import { CompanionPetOverlay, contributePets } from "./client/pets.js";
import { RecoveryPanel } from "./client/recovery.js";
import { CreativePanel, contributeCreativeThemes } from "./client/creative.js";
import { ChannelsPanel } from "./client/channels.js";
import { RuntimePanel } from "./client/runtime.js";

const sections = [
  { id: "companion", title: "主会话与督办", Component: CompanionPanel },
  { id: "boards", title: "看板", Component: BoardsPanel },
  { id: "router", title: "消息 Router", Component: RouterPanel },
  { id: "notifications", title: "通知", Component: NotificationsPanel },
  { id: "recovery", title: "重启恢复", Component: RecoveryPanel },
  { id: "creative", title: "文本、主题与导出", Component: CreativePanel },
  { id: "channels", title: "飞书渠道", Component: ChannelsPanel },
  { id: "runtime", title: "运行工具", Component: RuntimePanel },
] as const;

export function WorkbenchScreen(props: PluginScreenProps) {
  const section = sections.find((item) => item.id === props.params.section) ?? sections[0];
  const Panel = section.Component;
  const styles = useMemo(
    () => ({
      root: { flex: 1, minHeight: 0, backgroundColor: props.theme.colors.surface0 },
      tabs: {
        flexGrow: 0,
        flexShrink: 0,
        borderBottomWidth: 1,
        borderColor: props.theme.colors.border,
      },
      panel: { flex: 1, minHeight: 0 },
    }),
    [props.theme],
  );
  return (
    <View style={styles.root}>
      <ScrollView horizontal style={styles.tabs} contentContainerStyle={tabContainer}>
        {sections.map((item) => (
          <WorkbenchTab
            key={item.id}
            item={item}
            selected={section.id === item.id}
            screen={props}
          />
        ))}
      </ScrollView>
      <View style={styles.panel}>
        <Panel {...props} />
      </View>
    </View>
  );
}

const tabContainer = { gap: 6, padding: 12 };
const sidebarStyle = { padding: 10 };
function WorkbenchTab({
  item,
  selected,
  screen,
}: {
  item: (typeof sections)[number];
  selected: boolean;
  screen: PluginScreenProps;
}) {
  const press = useCallback(
    () =>
      screen.openScreen({ screenId: "workbench", params: { ...screen.params, section: item.id } }),
    [screen, item.id],
  );
  const state = useMemo(() => ({ selected }), [selected]);
  const style = useMemo(
    () => ({
      padding: 10,
      borderRadius: 6,
      backgroundColor: selected ? screen.theme.colors.surface2 : screen.theme.colors.surface1,
    }),
    [selected, screen.theme],
  );
  const textStyle = useMemo(
    () => ({ color: selected ? screen.theme.colors.accent : screen.theme.colors.foreground }),
    [selected, screen.theme],
  );
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={state}
      aria-selected={selected}
      onPress={press}
      style={style}
    >
      <Text style={textStyle}>{item.title}</Text>
    </Pressable>
  );
}

function WorkbenchSidebar({ theme, openScreen }: PluginSidebarItemProps) {
  const press = useCallback(() => openScreen({ screenId: "workbench" }), [openScreen]);
  const textStyle = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Paseo 协作工作台"
      onPress={press}
      style={sidebarStyle}
    >
      <Text style={textStyle}>▦ Paseo 协作工作台</Text>
    </Pressable>
  );
}

export default function contribute(client: PluginClientContext): () => void {
  const cleanups = [
    contributeCreativeThemes(client),
    contributeNotificationPresence(client),
    contributePets(client),
    client.addOverlay({ id: "companion-pet", Component: CompanionPetOverlay }),
    client.addScreen({ id: "workbench", title: "Paseo 协作工作台", Component: WorkbenchScreen }),
    client.addSidebarHeaderItem({
      id: "workbench",
      title: "Paseo 协作工作台",
      Component: WorkbenchSidebar,
    }),
  ];
  return () => cleanups.toReversed().forEach((cleanup) => cleanup());
}
