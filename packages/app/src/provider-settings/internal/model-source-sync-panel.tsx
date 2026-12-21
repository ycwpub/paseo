/* eslint-disable react-perf/jsx-no-new-function-as-prop */
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ModelSourceSyncReport } from "@getpaseo/protocol/model-sources";
import { Button } from "@/components/ui/button";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { ModelSourcePruneSheet, type ModelSourcePruneTarget } from "./model-source-prune-sheet";

export interface ModelSourceAliasSuggestion {
  from: string;
  to: string;
  reason: string;
  sourceId: string;
}

export function ModelSourceSyncPanel({
  showAdd,
  onAdd,
  clientReady,
  canPrune,
  sourceCount,
  aliases,
  syncing,
  syncError,
  pruneMessage,
  rewriteMessage,
  pruneTargets,
  reports,
  suggestions,
  onSync,
  onSyncAndPrune,
  onRewriteAgents,
  onApplySuggestion,
  onConfirmPrune,
  onClosePrune,
}: {
  showAdd: boolean;
  onAdd: () => void;
  clientReady: boolean;
  canPrune: boolean;
  sourceCount: number;
  aliases: Record<string, string>;
  syncing: "sync" | "prune" | null;
  syncError: string | null;
  pruneMessage: string | null;
  rewriteMessage: string | null;
  pruneTargets: ModelSourcePruneTarget[] | null;
  reports: ModelSourceSyncReport[];
  suggestions: ModelSourceAliasSuggestion[];
  onSync: () => void;
  onSyncAndPrune: () => void;
  onRewriteAgents: (aliases: Record<string, string>) => void;
  onApplySuggestion: (from: string, to: string) => void;
  onConfirmPrune: () => Promise<void>;
  onClosePrune: () => void;
}) {
  const { t: rawT } = useTranslation();
  const t = rawT as unknown as (key: string, options?: Record<string, unknown>) => string;
  const hasAliases = Object.keys(aliases).length > 0;
  return (
    <>
      <View style={styles.actions}>
        {showAdd ? (
          <Button variant="outline" size="sm" onPress={onAdd} testID="model-source-add">
            {t("modelSources.add")}
          </Button>
        ) : null}
        <Button
          variant="default"
          size="sm"
          loading={syncing === "sync"}
          disabled={!clientReady || syncing !== null}
          onPress={onSync}
          testID="model-source-sync"
        >
          {t("modelSources.syncNow")}
        </Button>
        {canPrune && sourceCount > 0 ? (
          <Button
            variant="destructive"
            size="sm"
            loading={syncing === "prune"}
            disabled={!clientReady || syncing !== null}
            onPress={onSyncAndPrune}
            testID="model-source-sync-prune"
          >
            {t("modelSources.syncAndPrune")}
          </Button>
        ) : null}
        {hasAliases ? (
          <Button
            variant="outline"
            size="sm"
            onPress={() => onRewriteAgents(aliases)}
            testID="model-source-rewrite-agents"
          >
            {t("modelSources.rewriteAgents")}
          </Button>
        ) : null}
      </View>
      {canPrune && sourceCount > 0 ? (
        <Text style={styles.hint} testID="model-source-sync-hint">
          {t("modelSources.syncHint")}
        </Text>
      ) : null}
      {syncError ? (
        <Text accessibilityRole="alert" style={styles.error} testID="model-source-error">
          {syncError}
        </Text>
      ) : null}
      {pruneMessage ? (
        <Text style={styles.hint} testID="model-source-prune-result">
          {pruneMessage}
        </Text>
      ) : null}
      {rewriteMessage ? (
        <Text style={styles.hint} testID="model-source-rewrite-result">
          {rewriteMessage}
        </Text>
      ) : null}
      {suggestions.length > 0 ? (
        <SettingsCard>
          {suggestions.map((suggestion) => (
            <SettingsRow
              key={`${suggestion.sourceId}-${suggestion.from}-${suggestion.to}`}
              label={`${suggestion.from} → ${suggestion.to}`}
              hint={suggestion.reason}
            >
              <Button
                size="sm"
                variant="outline"
                onPress={() => onApplySuggestion(suggestion.from, suggestion.to)}
                testID={`model-source-apply-alias-${suggestion.from}`}
              >
                {t("modelSources.applyAlias")}
              </Button>
            </SettingsRow>
          ))}
        </SettingsCard>
      ) : null}
      {reports.length > 0 ? (
        <Text style={styles.hint} testID="model-source-last-sync">
          {reports
            .map((report) =>
              t("modelSources.syncSummary", {
                source: report.sourceId,
                added: report.added.length,
                removed: report.removed.length,
                updated: report.updated.length,
              }),
            )
            .join("\n")}
        </Text>
      ) : null}
      {pruneTargets ? (
        <ModelSourcePruneSheet
          targets={pruneTargets}
          onClose={onClosePrune}
          onConfirm={onConfirmPrune}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", gap: theme.spacing[2], flexWrap: "wrap" },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
  },
}));
