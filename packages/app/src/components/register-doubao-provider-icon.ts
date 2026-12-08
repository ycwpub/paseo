import { DoubaoIcon } from "./icons/doubao-icon";
import type { ProviderIconComponent } from "./provider-icons";

export function registerDoubaoProviderIcon(icons: Record<string, ProviderIconComponent>): void {
  icons.doubao = DoubaoIcon;
}
