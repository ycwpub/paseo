// The workbench does not request host text assistance. Keep that unrelated plugin
// boundary out of focused browser tests while using real form and button controls.
import type { ReactNode } from "react";

export function HostTextAssistControl() {
  return null;
}
export function HostTextAssistScope(props: { children?: ReactNode }) {
  return props.children ?? null;
}
export function ComposerTextAssist(_props?: unknown) {
  return null;
}
