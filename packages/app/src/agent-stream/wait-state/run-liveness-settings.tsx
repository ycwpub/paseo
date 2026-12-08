import React, { useCallback, useEffect, useState } from "react";
import { View, Text, Switch } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import {
  RunLivenessConfigSchema,
  type RunLivenessConfig,
} from "@getpaseo/protocol/run-liveness-messages";
import { useRunLivenessBinding, type RunLivenessBinding } from "./use-run-liveness-binding";

function ConnectedSettings({ binding }: { binding: RunLivenessBinding }) {
  const [config, setConfig] = useState<RunLivenessConfig | null>(null);
  const [inactivity, setInactivity] = useState("");
  const [interval, setInterval] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let mounted = true;
    void binding.client
      .getRunLivenessConfig()
      .then(({ config: loadedConfig }) => {
        if (!mounted || !binding.isCurrent()) return;
        setConfig(loadedConfig);
        setInactivity(String(loadedConfig.inactivityMs));
        setInterval(String(loadedConfig.checkIntervalMs));
        return undefined;
      })
      .catch((loadError: unknown) => {
        if (mounted && binding.isCurrent()) setError(String(loadError));
      });
    return () => {
      mounted = false;
    };
  }, [binding]);
  const save = useCallback(async () => {
    if (!config || !binding.isCurrent() || saving) return;
    const parsed = RunLivenessConfigSchema.safeParse({
      ...config,
      inactivityMs: Number(inactivity),
      checkIntervalMs: Number(interval),
    });
    if (!parsed.success) {
      setError("Use positive integer milliseconds, at most 24h.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await binding.client.configureRunLiveness(parsed.data);
      if (binding.isCurrent()) setConfig(result.config);
    } catch (saveError) {
      if (binding.isCurrent()) setError(String(saveError));
    } finally {
      if (binding.isCurrent()) setSaving(false);
    }
  }, [binding, config, inactivity, interval, saving]);
  const onSave = useCallback(() => {
    void save();
  }, [save]);
  const onEnabledChange = useCallback((enabled: boolean) => {
    setConfig((previous) => (previous ? { ...previous, enabled } : previous));
  }, []);
  return (
    <View style={styles.card}>
      <Text style={styles.text}>Run liveness</Text>
      <Text style={styles.text}>
        Daemon-local settings. Reminders are sent at most once per run.
      </Text>
      {config && (
        <>
          <Switch
            accessibilityLabel="Enable no-progress reminders"
            value={config.enabled}
            onValueChange={onEnabledChange}
          />
          <FormTextInput
            style={styles.input}
            accessibilityLabel="Inactivity milliseconds"
            value={inactivity}
            onChangeText={setInactivity}
            keyboardType="numeric"
          />
          <FormTextInput
            style={styles.input}
            accessibilityLabel="Check interval milliseconds"
            value={interval}
            onChangeText={setInterval}
            keyboardType="numeric"
          />
          <PressHighlight onPress={onSave} disabled={saving} accessibilityRole="button">
            <Text style={styles.text}>Save liveness settings</Text>
          </PressHighlight>
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={styles.text}>
          {error}
        </Text>
      )}
    </View>
  );
}
export function RunLivenessSettings({ serverId }: { serverId: string }) {
  const { binding } = useRunLivenessBinding(serverId);
  return binding ? <ConnectedSettings binding={binding} /> : null;
}
const styles = StyleSheet.create((theme) => ({
  card: { gap: 12, padding: 16, backgroundColor: theme.colors.surface0, borderRadius: 12 },
  text: { color: theme.colors.foreground },
  input: {
    color: theme.colors.foreground,
    padding: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
}));
