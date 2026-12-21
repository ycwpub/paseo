/* eslint-disable react-perf/jsx-no-new-function-as-prop */
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";

export interface ModelSourcePruneTarget {
  id: string;
  label: string;
}

export function ModelSourcePruneSheet({
  targets,
  onClose,
  onConfirm,
}: {
  targets: ModelSourcePruneTarget[];
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const header = useMemo(() => ({ title: t("modelSources.pruneConfirmTitle") }), [t]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useCallback(() => {
    setBusy(true);
    setError(null);
    void onConfirm()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setBusy(false));
  }, [onConfirm]);
  return (
    <AdaptiveModalSheet
      visible
      onClose={onClose}
      header={header}
      desktopMaxWidth={540}
      testID="model-source-prune-sheet"
    >
      <View style={[settingsStyles.section, styles.form]}>
        <Text>{t("modelSources.pruneConfirmDescription", { count: targets.length })}</Text>
        <View testID="model-source-prune-models">
          {targets.map((target) => (
            <Text key={target.id}>
              {target.label} · {target.id}
            </Text>
          ))}
        </View>
        {error ? (
          <Text accessibilityRole="alert" testID="model-source-prune-error">
            {error}
          </Text>
        ) : null}
        <Button
          variant="destructive"
          onPress={confirm}
          disabled={busy}
          loading={busy}
          testID="model-source-prune-confirm"
        >
          {t("modelSources.pruneConfirmAction", { count: targets.length })}
        </Button>
        <Button
          variant="outline"
          onPress={onClose}
          disabled={busy}
          testID="model-source-prune-cancel"
        >
          {t("common.actions.cancel")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: { gap: theme.spacing[3] },
}));
