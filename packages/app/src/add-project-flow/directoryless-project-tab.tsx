import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { isWeb } from "@/constants/platform";
import type { AddProjectHost } from "./model";
import type { AddProjectTabView } from "./tab-view";
import type { AddProjectActions } from "./use-add-project-actions";

export function directorylessProjectView(
  name: string,
  host: AddProjectHost | null,
  actions: AddProjectActions,
): AddProjectTabView {
  const available = host?.canAddProject && host.canCreateDirectorylessProject;
  return {
    rows: [],
    activeIndex: 0,
    notice: null,
    unavailable: available ? null : i18n.t("addProjectFlow.unavailable.multiDirectory"),
    primary: {
      label: i18n.t("addProjectFlow.create"),
      submit: available && name.trim() ? () => actions.createDirectorylessProject(name) : null,
    },
  };
}

export function DirectorylessProjectTab({
  view,
  name,
  disabled,
  autoFocus,
  onNameChange,
}: {
  view: AddProjectTabView;
  name: string;
  disabled: boolean;
  autoFocus: boolean;
  onNameChange: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <View>
      <Field label={t("addProjectFlow.name")} hint={view.unavailable ?? undefined}>
        <FormTextInput
          initialValue={name}
          onChangeText={onNameChange}
          onSubmitEditing={isWeb ? undefined : (view.primary.submit ?? undefined)}
          placeholder={t("addProjectFlow.multiDirectoryName")}
          accessibilityLabel={t("addProjectFlow.multiDirectoryName")}
          autoFocus={autoFocus}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          editable={!disabled && !view.unavailable}
          testID="add-project-flow-input"
        />
      </Field>
    </View>
  );
}
