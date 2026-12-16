import type { SelectFieldDisplay, SelectFieldOption } from "@/components/ui/select-field";

export function larkCommandDisplay(
  options: readonly SelectFieldOption<string>[],
  value: string,
  fallback?: SelectFieldDisplay | null,
) {
  return options.find((option) => option.value === value) ?? fallback ?? { label: value || "默认" };
}
