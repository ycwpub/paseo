import type { ComponentProps } from "react";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { SettingsCard, SettingsSection } from "@/components/settings";

export type ArkEditorPresentation = "sheet" | "page";
export function ArkEditorFrame({
  presentation = "sheet",
  sectionTitle,
  ...props
}: Omit<ComponentProps<typeof AdaptiveModalSheet>, "presentation"> & {
  presentation?: ArkEditorPresentation;
  sectionTitle: string;
}) {
  if (presentation === "page")
    return (
      <SettingsSection title={sectionTitle} testID={props.testID}>
        <SettingsCard>{props.children}</SettingsCard>
      </SettingsSection>
    );
  return <AdaptiveModalSheet {...props} />;
}
