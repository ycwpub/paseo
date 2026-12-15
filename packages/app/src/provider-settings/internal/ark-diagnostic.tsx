import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ArkConnectionDiagnostic } from "@getpaseo/protocol/ark-models";
import { arkWarningKey } from "./ark-connection-form";

export function ArkDiagnostic({ diagnostic }: { diagnostic: ArkConnectionDiagnostic }) {
  const { t } = useTranslation();
  const warnings = Array.from(
    new Set(["arkConnections.runtimeUnverified", ...diagnostic.warnings.map(arkWarningKey)]),
  );
  return (
    <View style={styles.diagnostic} accessibilityLiveRegion="polite" testID="ark-diagnostic">
      <Text style={styles.label}>
        {t(diagnostic.verified ? "arkConnections.modelPassed" : "arkConnections.modelUntested")}
      </Text>
      <Text style={styles.hint}>
        {t("arkConnections.credential", {
          name: diagnostic.credential.envVar,
          status: t(`arkConnections.credentials.${diagnostic.credential.status}`),
        })}
      </Text>
      {diagnostic.agents.map((agent) => (
        <Text key={agent.agent} style={styles.hint}>
          {t("arkConnections.agent", {
            agent: agent.agent,
            status: t(`arkConnections.agents.${agent.status}`),
          })}
        </Text>
      ))}
      {diagnostic.model?.model ? (
        <Text style={styles.hint}>
          {t("arkConnections.model", { model: diagnostic.model.model })}
        </Text>
      ) : null}
      {diagnostic.model?.contextWindow ? (
        <Text style={styles.hint}>
          {t("arkConnections.context", {
            tokens: diagnostic.model.contextWindow,
            source: t(`arkConnections.sources.${diagnostic.model.source ?? "unknown"}`),
          })}
        </Text>
      ) : null}
      {warnings.map((key) => (
        <Text key={key} style={styles.hint}>
          {t(key)}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  diagnostic: {
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    gap: theme.spacing[2],
  },
}));
