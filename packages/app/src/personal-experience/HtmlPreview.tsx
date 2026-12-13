import { Text } from "react-native";
export function HtmlPreview({ html, title }: { html: string; title: string }) {
  return (
    <Text accessibilityLabel={title}>
      {"Native HTML runtime not connected. Source preview:\n"}
      {html}
    </Text>
  );
}
