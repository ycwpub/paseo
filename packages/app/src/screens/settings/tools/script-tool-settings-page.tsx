import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { ScriptToolEditor } from "./script-tool-editor";
import { toolCatalogQueryKey } from "./tool-catalog-model";

interface ScriptToolSettingsPageProps {
  serverId: string;
  toolId?: string;
  onDone: () => void;
}

function ScriptToolSettingsSession({ serverId, toolId, onDone }: ScriptToolSettingsPageProps) {
  const queryClient = useQueryClient();
  const navigation = useNavigation();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: toolCatalogQueryKey(serverId), exact: true }),
    [queryClient, serverId],
  );
  const close = useCallback(() => {
    // A successful mutation still refreshes its Host after leaving this session.
    // Its delayed completion must not dismiss a different page.
    if (mounted.current && navigation.isFocused()) onDone();
  }, [navigation, onDone]);
  return <ScriptToolEditor serverId={serverId} id={toolId} onSaved={refresh} onClose={close} />;
}

export function ScriptToolSettingsPage(props: ScriptToolSettingsPageProps) {
  return (
    <ScriptToolSettingsSession key={JSON.stringify([props.serverId, props.toolId])} {...props} />
  );
}
