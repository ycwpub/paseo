import type { PluginOverlayContribution, PluginOverlayProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { View, StyleSheet } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHosts } from "@/runtime/host-runtime";
import { usePluginHostNavigation } from "../host-navigation";
import { PluginInstallationProvider } from "../installation-provider";
import { pluginThemeMapping, renderNothing } from "../item-host";
import { usePluginOpenScreen } from "../navigation";
import { resolvePluginPlatform } from "../platform";
import { useInstalledPlugins } from "../registry";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import type { InstalledPlugin } from "../types";

const lifetimeKeys = new WeakMap<AbortController, number>();
let nextLifetimeKey = 1;
function lifetimeKey(lifetime: AbortController): number {
  let key = lifetimeKeys.get(lifetime);
  if (key === undefined) {
    key = nextLifetimeKey++;
    lifetimeKeys.set(lifetime, key);
  }
  return key;
}

/** Mount every installation's overlays independently of the current screen or sidebar selection. */
export function PluginOverlays() {
  const plugins = useInstalledPlugins();
  const targets = plugins.flatMap((plugin) =>
    plugin.lifetime.signal.aborted
      ? []
      : (plugin.overlays ?? []).map((overlay) => ({ plugin, overlay })),
  );
  if (targets.length === 0) return null;
  return (
    <View pointerEvents="box-none" style={styles.layer} testID="plugin-overlays">
      {targets.map(({ plugin, overlay }) => (
        <ThemedPluginOverlayHost
          key={`${lifetimeKey(plugin.lifetime)}/${overlay.id}`}
          plugin={plugin}
          overlay={overlay}
          uniProps={pluginThemeMapping}
        />
      ))}
    </View>
  );
}

function PluginOverlayHost({
  plugin,
  overlay,
  theme,
}: {
  plugin: InstalledPlugin;
  overlay: PluginOverlayContribution;
  theme: PluginOverlayProps["theme"];
}) {
  const compact = useIsCompactFormFactor();
  const hosts = useHosts();
  const label = hosts.find((host) => host.serverId === plugin.serverId)?.label ?? plugin.serverId;
  const host = useMemo(() => ({ id: plugin.serverId, label }), [plugin.serverId, label]);
  const layout = useMemo(() => ({ compact, platform: resolvePluginPlatform() }), [compact]);
  const navigation = usePluginHostNavigation(plugin.serverId);
  const openScreen = usePluginOpenScreen(plugin);
  const Component = overlay.Component;
  return (
    <View pointerEvents="box-none" style={styles.surface}>
      <SurfaceErrorBoundary
        installation={plugin.lifetime}
        Surface={Component}
        renderError={renderNothing}
      >
        <PluginInstallationProvider plugin={plugin}>
          <Component
            theme={theme}
            host={host}
            layout={layout}
            navigation={navigation}
            openScreen={openScreen}
          />
        </PluginInstallationProvider>
      </SurfaceErrorBoundary>
    </View>
  );
}

const ThemedPluginOverlayHost = withUnistyles(PluginOverlayHost);
const styles = StyleSheet.create({
  // A fixed stacking context contains plugin z-indices below app popovers and modals.
  layer: { ...StyleSheet.absoluteFill, zIndex: 0, overflow: "hidden" },
  surface: { ...StyleSheet.absoluteFill, zIndex: 0 },
});
