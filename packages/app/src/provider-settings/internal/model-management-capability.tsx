import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { useHostFeature } from "@/runtime/host-features";

// COMPAT(modelProviderManagement): added in v0.19.2; remove after 2027-06-15.
export function useModelManagementCapability(serverId: string | null) {
  return useHostFeature(serverId, "modelProviderManagement");
}
export function ModelManagementUpgrade() {
  const { t } = useTranslation();
  return (
    <Text accessibilityRole="alert" testID="model-management-upgrade">
      {t("modelManagement.upgrade")}
    </Text>
  );
}
