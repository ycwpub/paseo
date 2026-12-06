import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginAppState } from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

export function usePluginAppGeneration(input: {
  active: boolean;
  client: Pick<DaemonClient, "generatePluginApp"> | null;
  pluginId: string;
  appId: string;
  projectId: string;
  onGenerated: (app: PluginAppState) => void;
}) {
  const { active, client, pluginId, appId, projectId, onGenerated } = input;
  const [prompt, setPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epoch = useRef(0);
  const inFlight = useRef(false);
  useEffect(() => {
    epoch.current += 1;
    inFlight.current = false;
    setPrompt("");
    setGenerating(false);
    setError(null);
    return () => {
      epoch.current += 1;
    };
  }, [active, client, pluginId, appId, projectId]);

  const generate = useCallback(async () => {
    if (!active || !client || !prompt.trim() || inFlight.current) return;
    const requestEpoch = epoch.current;
    inFlight.current = true;
    setGenerating(true);
    setError(null);
    try {
      const result = await client.generatePluginApp(pluginId, appId, projectId, prompt.trim());
      if (requestEpoch !== epoch.current) return;
      if (result.error) throw new Error(result.error);
      if (!result.app) throw new Error("No generated page returned");
      onGenerated(result.app);
    } catch (failure) {
      if (requestEpoch === epoch.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (requestEpoch === epoch.current) {
        inFlight.current = false;
        setGenerating(false);
      }
    }
  }, [active, client, pluginId, appId, projectId, prompt, onGenerated]);

  return { prompt, setPrompt, generating, error, generate };
}
