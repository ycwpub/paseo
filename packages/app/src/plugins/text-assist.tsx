import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { PluginRpcProvider } from "@getpaseo/plugin/client/host";
import { withUnistyles } from "react-native-unistyles";
import { View, type StyleProp, type ViewStyle } from "react-native";
import type { Theme } from "@/styles/theme";
import { useAppSettings } from "@/hooks/use-settings";
import { useInstalledPlugin } from "./registry";
import {
  TextAssistControl,
  type TextAssistOptions,
} from "../../../../plugins/agent-dock-workbench/client/text-assist";

export interface HostTextAssistOptions extends TextAssistOptions {
  serverId?: string;
  label?: string;
}
const FieldScope = createContext<HostTextAssistOptions | null>(null);
const ThemedTextAssist = withUnistyles(TextAssistControl);
const assistTheme = (theme: Theme) => ({ colors: theme.colors });

/** Explicit scope for nested settings fields; never guesses the active host. */
export function HostTextAssistScope({
  children,
  style,
  ...scope
}: HostTextAssistOptions & { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <FieldScope.Provider value={scope}>
      {style ? <View style={style}>{children}</View> : children}
    </FieldScope.Provider>
  );
}

type HostTextAssistControlProps = HostTextAssistOptions & {
  getValue: () => string;
  onChangeText: (text: string) => void;
  disabled?: boolean;
};

export function HostTextAssistControl(props: HostTextAssistControlProps) {
  const { settings, isLoading } = useAppSettings();
  if (isLoading || !settings.showTextAssist) return null;
  return <EnabledHostTextAssistControl {...props} />;
}

function EnabledHostTextAssistControl({
  serverId,
  label = "Text",
  context,
  resetKey,
  mode,
  maxLength,
  getValue,
  onChangeText,
  disabled,
}: HostTextAssistControlProps) {
  const scope = useContext(FieldScope);
  const hostId = serverId ?? scope?.serverId ?? "";
  const plugin = useInstalledPlugin(hostId, "agent-dock-workbench");
  const installation = useRef({ plugin, revision: 0 });
  if (installation.current.plugin !== plugin)
    installation.current = { plugin, revision: installation.current.revision + 1 };
  const resolvedContext = useCallback(
    () => ({
      ...(typeof scope?.context === "function" ? scope.context() : scope?.context),
      ...(typeof context === "function" ? context() : context),
    }),
    [scope, context],
  );
  if (!plugin || plugin.lifetime.signal.aborted) return null;
  return (
    <PluginRpcProvider invoke={plugin.invoke} subscribe={plugin.subscribe}>
      <ThemedTextAssist
        uniProps={assistTheme}
        key={`${hostId}:${installation.current.revision}:${String(scope?.resetKey ?? "")}:${String(resetKey ?? "")}`}
        mode={mode}
        label={label}
        context={resolvedContext}
        resetKey={resetKey ?? scope?.resetKey}
        maxLength={maxLength}
        getValue={getValue}
        onChangeText={onChangeText}
        disabled={disabled}
      />
    </PluginRpcProvider>
  );
}

/** The composer has an external text store; subscribe here instead of rerendering its controls. */
export function ComposerTextAssist({
  text,
  ...props
}: Omit<HostTextAssistOptions, "mode"> & {
  text: { subscribe: (listener: () => void) => () => void; getSnapshot: () => string };
  onChangeText: (text: string) => void;
  disabled?: boolean;
}) {
  useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  return <HostTextAssistControl {...props} mode="message_polish" getValue={text.getSnapshot} />;
}
