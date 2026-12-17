// The workbench does not request host text assistance. Keep that unrelated plugin
// boundary out of focused browser tests while using real form and button controls.
export function HostTextAssistControl() {
  return null;
}
