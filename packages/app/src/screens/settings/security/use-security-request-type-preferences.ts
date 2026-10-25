import { useCallback, useEffect, useMemo, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { SecurityRequestHistoryKind } from "@getpaseo/protocol/messages";
import {
  loadIgnoredChildNodeIds,
  saveIgnoredChildNodeIds,
  securityRequestTypePreferenceKey,
} from "./security-request-type-preferences";

export function useSecurityRequestTypePreferences(input: {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind?: SecurityRequestHistoryKind;
}) {
  const { projectId, scope, serverId, kind } = input;
  const key = useMemo(
    () => securityRequestTypePreferenceKey({ serverId, scope, projectId, kind }),
    [projectId, scope, serverId, kind],
  );
  const [ignoredNodeIds, setIgnoredNodeIds] = useState<Set<string>>(new Set());
  const [isLoaded, setIsLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoaded(false);
    setError(null);
    void (async () => {
      try {
        const nodeIds = await loadIgnoredChildNodeIds(AsyncStorage, key);
        if (!cancelled) setIgnoredNodeIds(nodeIds);
      } catch (loadError) {
        if (!cancelled) {
          setIgnoredNodeIds(new Set());
          setError(loadError instanceof Error ? loadError.message : String(loadError));
        }
      } finally {
        if (!cancelled) setIsLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key]);

  const setIgnoreChildren = useCallback(
    async (nodeId: string, ignored: boolean) => {
      const previous = ignoredNodeIds;
      const next = new Set(previous);
      if (ignored) next.add(nodeId);
      else next.delete(nodeId);
      setIgnoredNodeIds(next);
      setIsSaving(true);
      setError(null);
      try {
        await saveIgnoredChildNodeIds(AsyncStorage, key, next);
      } catch (saveError) {
        setIgnoredNodeIds(previous);
        setError(saveError instanceof Error ? saveError.message : String(saveError));
        throw saveError;
      } finally {
        setIsSaving(false);
      }
    },
    [ignoredNodeIds, key],
  );

  return {
    ignoredNodeIds,
    isLoaded,
    isSaving,
    error,
    setIgnoreChildren,
  };
}
