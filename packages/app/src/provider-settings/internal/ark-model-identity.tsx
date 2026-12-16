import type { ArkModel } from "@getpaseo/protocol/ark-models";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { managementStyles } from "./management-styles";

interface Props {
  id: string;
  model: Pick<ArkModel, "endpoint" | "name" | "metadata">;
}

export function ArkModelIdentity({ id, model }: Props) {
  const { t } = useTranslation();
  const modelName = model.metadata?.model ?? t("arkConnections.metadataModelMissing");
  const displayName = model.name ?? t("arkConnections.displayNameMissing");
  return (
    <View style={styles.identity} testID={`ark-model-identity-${id}`}>
      <Text selectable style={managementStyles.id}>
        {t("arkConnections.fields.endpoint")}：{model.endpoint}
      </Text>
      <Text selectable>
        {t("arkConnections.fields.metadataModel")}：{modelName}
      </Text>
      <Text selectable>
        {t("arkConnections.fields.name")}：{displayName}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  identity: { gap: theme.spacing[1] },
}));
